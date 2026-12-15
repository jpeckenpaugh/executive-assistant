"""Backend regression tests for P0 correctness and validation behavior."""
from datetime import datetime, timedelta
from pathlib import Path


def counts(backend):
    from sqlalchemy import func, select
    with backend.db.SessionLocal() as session:
        return {
            model.__name__: session.scalar(select(func.count()).select_from(model))
            for model in (
                backend.models.Task,
                backend.models.Commitment,
                backend.models.Contact,
                backend.models.Note,
                backend.models.Reminder,
                backend.models.InboxItem,
            )
        }


def get_one(backend, model, **filters):
    from sqlalchemy import select
    with backend.db.SessionLocal() as session:
        query = select(model)
        for key, value in filters.items():
            query = query.where(getattr(model, key) == value)
        return session.scalars(query).first()


def get_all(backend, model, **filters):
    from sqlalchemy import select
    with backend.db.SessionLocal() as session:
        query = select(model)
        for key, value in filters.items():
            query = query.where(getattr(model, key) == value)
        return list(session.scalars(query).all())


def test_database_url_uses_temp_file(backend, client):
    assert backend.db_file.exists()
    assert backend.db.DATABASE_URL.startswith("sqlite:///")
    assert str(backend.db_file) in backend.db.DATABASE_URL


def test_seed_runs_once_and_is_idempotent(backend, client):
    before = counts(backend)
    assert before["Contact"] == 1
    assert before["Commitment"] == 1
    assert before["Task"] == 2
    assert before["Note"] == 1
    assert before["Reminder"] == 1
    assert before["InboxItem"] == 1

    with backend.db.SessionLocal() as session:
        backend.seed.seed(session)
        backend.seed.seed(session)

    assert counts(backend) == before


def test_reset_samples_preserves_user_records_without_duplicating(backend, client):
    r = client.post("/tasks/new", data={"title": "User task", "priority": "high"}, follow_redirects=False)
    assert r.status_code == 303
    r = client.post("/contacts/new", data={"name": "User Contact", "email": "user@example.com"}, follow_redirects=False)
    assert r.status_code == 303
    sample_before = counts(backend)

    for _ in range(2):
        r = client.post("/seed/reset", follow_redirects=False)
        assert r.status_code == 303

    after = counts(backend)
    assert after["Task"] == sample_before["Task"]
    assert after["Contact"] == sample_before["Contact"]
    assert after["Commitment"] == sample_before["Commitment"]
    assert after["Note"] == sample_before["Note"]
    assert after["Reminder"] == sample_before["Reminder"]
    assert after["InboxItem"] == sample_before["InboxItem"]
    assert get_one(backend, backend.models.Task, title="User task") is not None
    assert get_one(backend, backend.models.Contact, name="User Contact") is not None
    assert len(get_all(backend, backend.models.Contact, is_sample=True)) == 1
    assert len(get_all(backend, backend.models.Task, is_sample=True)) == 2


def test_task_recurrence_completion_advances_next_occurrence_once(backend, client):
    due = datetime(2030, 1, 1, 9, 0, 0)
    r = client.post(
        "/tasks/new",
        data={
            "title": "Weekly report",
            "priority": "medium",
            "due_at": due.strftime("%Y-%m-%dT%H:%M"),
            "recurrence": "weekly",
        },
        follow_redirects=False,
    )
    assert r.status_code == 303
    task = get_one(backend, backend.models.Task, title="Weekly report")
    assert task is not None

    r = client.post(f"/tasks/{task.id}/complete", follow_redirects=False)
    assert r.status_code == 303
    # Completing the same record again must not create another occurrence.
    r = client.post(f"/tasks/{task.id}/complete", follow_redirects=False)
    assert r.status_code == 303

    occurrences = get_all(backend, backend.models.Task, title="Weekly report")
    assert len(occurrences) == 2
    original = next(t for t in occurrences if t.id == task.id)
    following = next(t for t in occurrences if t.id != task.id)
    assert original.status == "completed"
    assert original.completed_at is not None
    assert following.status == "open"
    assert following.source_task_id == original.id
    assert following.due_at == due + timedelta(days=7)
    assert following.recurrence == "weekly"


def test_overlapping_commitment_warns_without_moving_existing(backend, client):
    r = client.post(
        "/commitments/new",
        data={
            "title": "Existing meeting",
            "kind": "meeting",
            "starts_at": "2030-02-01T10:00",
            "duration_minutes": "60",
            "location": "Room A",
        },
        follow_redirects=False,
    )
    assert r.status_code == 303
    first = get_one(backend, backend.models.Commitment, title="Existing meeting")
    original_start = first.starts_at

    r = client.post(
        "/commitments/new",
        data={
            "title": "Conflicting meeting",
            "kind": "meeting",
            "starts_at": "2030-02-01T10:30",
            "duration_minutes": "30",
            "location": "Room B",
        },
        follow_redirects=False,
    )
    assert r.status_code == 303
    assert "overlap" in r.headers["location"].lower()

    with backend.db.SessionLocal() as session:
        existing = session.get(backend.models.Commitment, first.id)
        conflict = get_one(backend, backend.models.Commitment, title="Conflicting meeting")
        assert existing.starts_at == original_start
        assert existing.duration_minutes == 60
        assert existing.status == "scheduled"
        assert conflict.starts_at == datetime(2030, 2, 1, 10, 30)
        assert conflict.duration_minutes == 30


def test_linked_reminder_visible_on_detail_pages_and_actions_update_right_record(backend, client):
    task = get_one(backend, backend.models.Task, title="Review weekly priorities")
    commitment = get_one(backend, backend.models.Commitment, title="Product planning")

    r = client.post(
        "/reminders/new",
        data={"title": "Task reminder", "remind_at": "2030-03-01T09:00", "task_id": str(task.id)},
        follow_redirects=False,
    )
    assert r.status_code == 303
    r = client.post(
        "/reminders/new",
        data={"title": "Commitment reminder", "remind_at": "2030-03-02T09:00", "commitment_id": str(commitment.id)},
        follow_redirects=False,
    )
    assert r.status_code == 303
    r = client.post(
        "/reminders/new",
        data={"title": "Unrelated reminder", "remind_at": "2030-03-03T09:00"},
        follow_redirects=False,
    )
    assert r.status_code == 303

    task_reminder = get_one(backend, backend.models.Reminder, title="Task reminder")
    commitment_reminder = get_one(backend, backend.models.Reminder, title="Commitment reminder")
    unrelated = get_one(backend, backend.models.Reminder, title="Unrelated reminder")

    task_page = client.get(f"/tasks/{task.id}/edit")
    assert task_page.status_code == 200
    assert "Task reminder" in task_page.text
    assert f"/reminders/{task_reminder.id}/acknowledge" in task_page.text
    assert f"/reminders/{task_reminder.id}/snooze" in task_page.text
    assert "Commitment reminder" not in task_page.text
    assert "Unrelated reminder" not in task_page.text

    commitment_page = client.get(f"/commitments/{commitment.id}/edit")
    assert commitment_page.status_code == 200
    assert "Commitment reminder" in commitment_page.text
    assert f"/reminders/{commitment_reminder.id}/acknowledge" in commitment_page.text
    assert f"/reminders/{commitment_reminder.id}/dismiss" in commitment_page.text
    assert "Task reminder" not in commitment_page.text

    new_time = "2030-04-05T11:30"
    r = client.post(
        f"/reminders/{task_reminder.id}/snooze",
        data={"remind_at": new_time, "next": f"/tasks/{task.id}/edit"},
        follow_redirects=False,
    )
    assert r.status_code == 303
    assert r.headers["location"].startswith(f"/tasks/{task.id}/edit?")
    with backend.db.SessionLocal() as session:
        snoozed = session.get(backend.models.Reminder, task_reminder.id)
        other = session.get(backend.models.Reminder, commitment_reminder.id)
        assert snoozed.status == "snoozed"
        assert snoozed.remind_at == datetime(2030, 4, 5, 11, 30)
        assert other.status == "upcoming"
        assert other.remind_at == datetime(2030, 3, 2, 9, 0)

    r = client.post(f"/reminders/{commitment_reminder.id}/acknowledge", data={}, follow_redirects=False)
    assert r.status_code == 303
    with backend.db.SessionLocal() as session:
        acknowledged = session.get(backend.models.Reminder, commitment_reminder.id)
        untouched = session.get(backend.models.Reminder, unrelated.id)
        assert acknowledged.status == "acknowledged"
        assert untouched.status == "upcoming"

    # Invalid snooze returns 422 and leaves the reminder unchanged.
    r = client.post(f"/reminders/{task_reminder.id}/snooze", data={"remind_at": ""}, follow_redirects=False)
    assert r.status_code == 422
    assert "New reminder time is required" in r.text
    with backend.db.SessionLocal() as session:
        assert session.get(backend.models.Reminder, task_reminder.id).status == "snoozed"


def test_invalid_task_form_returns_422_preserves_input_and_commits_nothing(backend, client):
    before = counts(backend)
    r = client.post(
        "/tasks/new",
        data={"title": "Invalid priority task", "description": "Keep this description", "priority": "urgent"},
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Invalid priority" in r.text
    assert "Keep this description" in r.text
    assert "Invalid priority task" in r.text
    assert counts(backend) == before

    r = client.post(
        "/tasks/new",
        data={"title": "", "description": "Preserved body", "priority": "high"},
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Title is required" in r.text
    assert "Preserved body" in r.text
    assert counts(backend) == before

    r = client.post(
        "/tasks/new",
        data={"title": "Bad due task", "description": "Keep me", "due_at": "not-a-date"},
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Due date" in r.text
    assert "Bad due task" in r.text
    assert "Keep me" in r.text
    assert counts(backend) == before


def test_invalid_commitment_form_returns_422_preserves_input_and_commits_nothing(backend, client):
    before = counts(backend)
    r = client.post(
        "/commitments/new",
        data={
            "title": "Bad duration",
            "kind": "meeting",
            "starts_at": "2030-05-01T10:00",
            "duration_minutes": "abc",
            "location": "Preserved room",
        },
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Duration must be" in r.text
    assert "Preserved room" in r.text
    assert "Bad duration" in r.text
    assert "2030-05-01T10:00" in r.text
    assert counts(backend) == before

    r = client.post(
        "/commitments/new",
        data={"title": "", "kind": "meeting", "starts_at": "2030-05-01T10:00", "duration_minutes": "30"},
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Title is required" in r.text
    assert "2030-05-01T10:00" in r.text
    assert counts(backend) == before


def test_invalid_contact_note_reminder_and_inbox_forms(backend, client):
    before = counts(backend)

    r = client.post("/contacts/new", data={"name": "", "email": "keep@example.com", "phone": "555-0100"}, follow_redirects=False)
    assert r.status_code == 422
    assert "Name is required" in r.text
    assert "keep@example.com" in r.text
    assert "555-0100" in r.text
    assert counts(backend) == before

    r = client.post("/notes/new", data={"title": "Keep note title", "content": "", "kind": "preparation"}, follow_redirects=False)
    assert r.status_code == 422
    assert "Content is required" in r.text
    assert "Keep note title" in r.text
    assert counts(backend) == before

    r = client.post(
        "/reminders/new",
        data={"title": "Keep reminder", "remind_at": "", "task_id": ""},
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Reminder time is required" in r.text
    assert "Keep reminder" in r.text
    assert counts(backend) == before

    r = client.post("/inbox/new", data={"content": "  "}, follow_redirects=False)
    assert r.status_code == 422
    assert "Content is required" in r.text
    assert counts(backend) == before


def test_invalid_inbox_process_is_atomic_and_edit_error_preserves_input(backend, client):
    r = client.post("/inbox/new", data={"content": "Process me as reminder"}, follow_redirects=False)
    assert r.status_code == 303
    item = get_one(backend, backend.models.InboxItem, content="Process me as reminder")
    before = counts(backend)

    r = client.post(
        f"/inbox/{item.id}/process",
        data={"processed_type": "reminder", "title": "Keep process title", "remind_at": ""},
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Reminder time is required" in r.text
    assert "Keep process title" in r.text
    assert "Process me as reminder" in r.text
    assert counts(backend) == before
    with backend.db.SessionLocal() as session:
        unchanged = session.get(backend.models.InboxItem, item.id)
        assert unchanged.status == "pending"
        assert unchanged.processed_type is None
        assert unchanged.processed_id is None

    r = client.post(f"/inbox/{item.id}/edit", data={"content": "  "}, follow_redirects=False)
    assert r.status_code == 422
    assert "Content is required" in r.text
    with backend.db.SessionLocal() as session:
        assert session.get(backend.models.InboxItem, item.id).content == "Process me as reminder"


def test_invalid_update_rolls_back_and_preserves_existing_record(backend, client):
    r = client.post("/contacts/new", data={"name": "Original Name", "email": "old@example.com"}, follow_redirects=False)
    assert r.status_code == 303
    contact = get_one(backend, backend.models.Contact, name="Original Name")
    r = client.post(
        f"/contacts/{contact.id}/edit",
        data={"name": "", "email": "new@example.com", "phone": "555-0199"},
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Name is required" in r.text
    assert "new@example.com" in r.text
    assert "555-0199" in r.text
    with backend.db.SessionLocal() as session:
        stored = session.get(backend.models.Contact, contact.id)
        assert stored.name == "Original Name"
        assert stored.email == "old@example.com"


def test_contact_delete_guarded_when_linked(backend, client):
    linked = get_one(backend, backend.models.Contact, name="Jordan Lee")
    assert linked is not None
    r = client.post(f"/contacts/{linked.id}/delete", follow_redirects=False)
    assert r.status_code == 422
    assert "must be unlinked" in r.text
    with backend.db.SessionLocal() as session:
        assert session.get(backend.models.Contact, linked.id) is not None

    r = client.post("/contacts/new", data={"name": "Unlinked Person"}, follow_redirects=False)
    assert r.status_code == 303
    unlinked = get_one(backend, backend.models.Contact, name="Unlinked Person")
    r = client.post(f"/contacts/{unlinked.id}/delete", follow_redirects=False)
    assert r.status_code == 303
    with backend.db.SessionLocal() as session:
        assert session.get(backend.models.Contact, unlinked.id) is None


def test_inbox_processing_creates_correct_records_atomically_and_dismiss_is_non_destructive(backend, client):
    # Process as task.
    client.post("/inbox/new", data={"content": "Task source content"}, follow_redirects=False)
    task_item = get_one(backend, backend.models.InboxItem, content="Task source content")
    r = client.post(
        f"/inbox/{task_item.id}/process",
        data={"processed_type": "task", "title": "Created from inbox", "priority": "high", "due_at": "2030-06-01T09:00"},
        follow_redirects=False,
    )
    assert r.status_code == 303
    created_task = get_one(backend, backend.models.Task, title="Created from inbox")
    assert created_task is not None
    assert created_task.description == "Task source content"
    assert created_task.priority == "high"
    assert created_task.due_at == datetime(2030, 6, 1, 9, 0)
    with backend.db.SessionLocal() as session:
        processed = session.get(backend.models.InboxItem, task_item.id)
        assert processed.status == "processed"
        assert processed.processed_type == "task"
        assert processed.processed_id == created_task.id

    # Process as note, using the inbox content for both title fallback and body.
    client.post("/inbox/new", data={"content": "Note source content"}, follow_redirects=False)
    note_item = get_one(backend, backend.models.InboxItem, content="Note source content")
    r = client.post(
        f"/inbox/{note_item.id}/process",
        data={"processed_type": "note", "title": "Inbox Note"},
        follow_redirects=False,
    )
    assert r.status_code == 303
    created_note = get_one(backend, backend.models.Note, title="Inbox Note")
    assert created_note is not None
    assert created_note.content == "Note source content"
    with backend.db.SessionLocal() as session:
        processed = session.get(backend.models.InboxItem, note_item.id)
        assert processed.status == "processed"
        assert processed.processed_type == "note"
        assert processed.processed_id == created_note.id

    # Process as reminder; blank optional title falls back to item content.
    client.post("/inbox/new", data={"content": "Reminder source content"}, follow_redirects=False)
    reminder_item = get_one(backend, backend.models.InboxItem, content="Reminder source content")
    r = client.post(
        f"/inbox/{reminder_item.id}/process",
        data={"processed_type": "reminder", "title": "", "remind_at": "2030-06-02T10:15"},
        follow_redirects=False,
    )
    assert r.status_code == 303
    created_reminder = get_one(backend, backend.models.Reminder, title="Reminder source content")
    assert created_reminder is not None
    assert created_reminder.remind_at == datetime(2030, 6, 2, 10, 15)
    with backend.db.SessionLocal() as session:
        processed = session.get(backend.models.InboxItem, reminder_item.id)
        assert processed.status == "processed"
        assert processed.processed_type == "reminder"
        assert processed.processed_id == created_reminder.id

    # Dismissal retains the item and creates nothing.
    client.post("/inbox/new", data={"content": "Dismiss me safely"}, follow_redirects=False)
    dismiss_item = get_one(backend, backend.models.InboxItem, content="Dismiss me safely")
    before = counts(backend)
    r = client.post(f"/inbox/{dismiss_item.id}/dismiss", follow_redirects=False)
    assert r.status_code == 303
    after = counts(backend)
    assert after["InboxItem"] == before["InboxItem"]
    assert after["Task"] == before["Task"]
    assert after["Note"] == before["Note"]
    assert after["Reminder"] == before["Reminder"]
    with backend.db.SessionLocal() as session:
        dismissed = session.get(backend.models.InboxItem, dismiss_item.id)
        assert dismissed is not None
        assert dismissed.content == "Dismiss me safely"
        assert dismissed.status == "dismissed"
    # Processing a dismissed item is rejected and creates nothing.
    before = counts(backend)
    r = client.post(
        f"/inbox/{dismiss_item.id}/process",
        data={"processed_type": "task", "title": "Should not exist"},
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Only pending items" in r.text
    assert counts(backend) == before


def test_invalid_task_commitment_and_note_updates_return_422_without_changes(backend, client):
    task = get_one(backend, backend.models.Task, title="Review weekly priorities")
    r = client.post(
        f"/tasks/{task.id}/edit",
        data={"title": "", "description": "edited description", "priority": "high"},
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Title is required" in r.text
    assert "edited description" in r.text
    with backend.db.SessionLocal() as session:
        stored = session.get(backend.models.Task, task.id)
        assert stored.title == "Review weekly priorities"
        assert stored.description != "edited description"

    commitment = get_one(backend, backend.models.Commitment, title="Product planning")
    original_start = commitment.starts_at
    r = client.post(
        f"/commitments/{commitment.id}/edit",
        data={
            "title": "Edited meeting title",
            "kind": "meeting",
            "starts_at": "not-a-date",
            "duration_minutes": "30",
        },
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Start time" in r.text
    assert "Edited meeting title" in r.text
    assert "not-a-date" in r.text
    with backend.db.SessionLocal() as session:
        stored = session.get(backend.models.Commitment, commitment.id)
        assert stored.title == "Product planning"
        assert stored.starts_at == original_start

    note = get_one(backend, backend.models.Note, title="Planning agenda")
    r = client.post(
        f"/notes/{note.id}/edit",
        data={"title": "Edited note title", "content": "", "kind": "preparation"},
        follow_redirects=False,
    )
    assert r.status_code == 422
    assert "Content is required" in r.text
    assert "Edited note title" in r.text
    with backend.db.SessionLocal() as session:
        stored = session.get(backend.models.Note, note.id)
        assert stored.title == "Planning agenda"
        assert stored.content == "Review milestones and risks."

    r = client.post(f"/tasks/{task.id}/postpone", data={"due_at": "bad-date"}, follow_redirects=False)
    assert r.status_code == 422
    assert "New due date" in r.text
    assert "bad-date" in r.text
    with backend.db.SessionLocal() as session:
        stored = session.get(backend.models.Task, task.id)
        assert stored.due_at == task.due_at
