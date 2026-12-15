"""HTML routes. Routers contain request parsing; services own multi-record rules."""
from datetime import timedelta
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import HTMLResponse, RedirectResponse
from sqlalchemy import or_, select
from sqlalchemy.orm import Session
from ..clock import now
from ..db import get_session
from ..models import Commitment, Contact, InboxItem, Note, Reminder, Task
from ..schemas import choice, local_datetime, text
from ..services.dashboard import context as dashboard_context
from ..services.recurrence import complete_task
from ..services.seed import reset_samples

router = APIRouter()
def redirect(url, message="Saved", next_url=None):
    if next_url and next_url.startswith("/") and not next_url.startswith("//"):
        sep = "&" if "?" in next_url else "?"
        return RedirectResponse(f"{next_url}{sep}message={message}", 303)
    return RedirectResponse(f"{url}?message={message}", 303)
def render(request, template, error=None, status=200, **data):
    if error is not None:
        data["error"] = error
    return request.app.state.templates.TemplateResponse(request, template, data, status_code=status)
def row(session, cls, ident):
    value=session.get(cls, ident)
    if not value: raise HTTPException(404, "Record not found")
    return value
async def data(request): return await request.form()
def ids(values): return [int(v) for v in values if str(v).isdigit()]
def error_text(exc):
    return str(getattr(exc, "detail", exc)) or "Invalid input"
def client_error(exc):
    return exc.status_code == 422 if isinstance(exc, HTTPException) else True
def next_url(form, default="/reminders"):
    value = form.get("next", "")
    return value if value.startswith("/") and not value.startswith("//") else default
def form_row(session, cls, raw, label):
    raw = str(raw or "").strip()
    if not raw:
        return None
    if not raw.isdigit():
        raise HTTPException(422, f"Invalid {label}")
    value = session.get(cls, int(raw))
    if not value:
        raise HTTPException(422, f"Invalid {label}")
    return value

def task_form_values(form=None, task=None):
    if form is not None:
        return {
            "title": form.get("title", ""), "description": form.get("description", ""),
            "priority": form.get("priority", "medium"), "due_at": form.get("due_at", ""),
            "recurrence": form.get("recurrence", "none"), "recurrence_until": form.get("recurrence_until", ""),
            "commitment_ids": ids(form.getlist("commitment_ids")),
            "contact_ids": ids(form.getlist("contact_ids")),
            "note_ids": ids(form.getlist("note_ids")),
        }
    if task is None:
        return {"title": "", "description": "", "priority": "medium", "due_at": "", "recurrence": "none", "recurrence_until": "", "commitment_ids": [], "contact_ids": [], "note_ids": []}
    return {
        "title": task.title, "description": task.description, "priority": task.priority,
        "due_at": task.due_at.strftime('%Y-%m-%dT%H:%M') if task.due_at else "",
        "recurrence": task.recurrence,
        "recurrence_until": task.recurrence_until.strftime('%Y-%m-%dT%H:%M') if task.recurrence_until else "",
        "commitment_ids": [x.id for x in task.commitments],
        "contact_ids": [x.id for x in task.contacts],
        "note_ids": [x.id for x in task.notes],
    }
def task_form_context(session, values, task=None, postpone_due_at=""):
    return dict(task=task, values=values, commitments=session.scalars(select(Commitment)).all(), contacts=session.scalars(select(Contact)).all(), notes=session.scalars(select(Note)).all(), task_reminders=session.scalars(select(Reminder).where(Reminder.task_id==task.id).order_by(Reminder.remind_at)).all() if task else [], postpone_due_at=postpone_due_at)

def commitment_form_values(form=None, commitment=None):
    if form is not None:
        return {
            "title": form.get("title", ""), "kind": form.get("kind", "other"),
            "starts_at": form.get("starts_at", ""), "duration_minutes": form.get("duration_minutes", ""),
            "location": form.get("location", ""), "attendees": form.get("attendees", ""),
            "notes": form.get("notes", ""),
            "contact_ids": ids(form.getlist("contact_ids")),
            "task_ids": ids(form.getlist("task_ids")),
        }
    if commitment is None:
        return {"title": "", "kind": "other", "starts_at": "", "duration_minutes": "", "location": "", "attendees": "", "notes": "", "contact_ids": [], "task_ids": []}
    return {
        "title": commitment.title, "kind": commitment.kind,
        "starts_at": commitment.starts_at.strftime('%Y-%m-%dT%H:%M'),
        "duration_minutes": commitment.duration_minutes if commitment.duration_minutes else "",
        "location": commitment.location, "attendees": commitment.attendees, "notes": commitment.notes,
        "contact_ids": [x.id for x in commitment.contacts],
        "task_ids": [x.id for x in commitment.tasks],
    }
def commitment_form_context(session, values, commitment=None):
    return dict(commitment=commitment, values=values, contacts=session.scalars(select(Contact)).all(), tasks=session.scalars(select(Task)).all(), warnings=[], commitment_reminders=session.scalars(select(Reminder).where(Reminder.commitment_id==commitment.id).order_by(Reminder.remind_at)).all() if commitment else [])

def contact_values(form=None, contact=None):
    fields = ["name", "email", "phone", "organization", "role", "relationship_context"]
    if form is not None:
        return {field: form.get(field, "") for field in fields}
    return {field: (getattr(contact, field) if contact else "") for field in fields}

def note_values(form=None, note=None):
    if form is not None:
        return {"title": form.get("title", ""), "content": form.get("content", ""), "kind": form.get("kind", "general"), "commitment_id": form.get("commitment_id", ""), "task_ids": ids(form.getlist("task_ids")), "contact_ids": ids(form.getlist("contact_ids"))}
    if note is None:
        return {"title": "", "content": "", "kind": "general", "commitment_id": "", "task_ids": [], "contact_ids": []}
    return {"title": note.title, "content": note.content, "kind": note.kind, "commitment_id": str(note.commitment_id) if note.commitment_id else "", "task_ids": [x.id for x in note.tasks], "contact_ids": [x.id for x in note.contacts]}
def note_form_context(session, values, note=None):
    return dict(note=note, values=values, tasks=session.scalars(select(Task)).all(), contacts=session.scalars(select(Contact)).all(), commitments=session.scalars(select(Commitment)).all())

def reminder_values(form=None):
    if form is not None:
        return {"title": form.get("title", ""), "remind_at": form.get("remind_at", ""), "task_id": form.get("task_id", ""), "commitment_id": form.get("commitment_id", "")}
    return {"title": "", "remind_at": "", "task_id": "", "commitment_id": ""}

@router.get("/", response_class=HTMLResponse)
def dashboard(request: Request, session: Session=Depends(get_session)):
    return render(request, "dashboard.html", **dashboard_context(session))

@router.get("/tasks", response_class=HTMLResponse)
def tasks(request: Request, status: str="", priority: str="", session: Session=Depends(get_session)):
    q=select(Task)
    if status: q=q.where(Task.status==choice(status,{"open","completed"},"status"))
    if priority: q=q.where(Task.priority==choice(priority,{"low","medium","high"},"priority"))
    return render(request,"tasks.html", tasks=session.scalars(q.order_by(Task.status,Task.due_at)).all(), filters={"status":status,"priority":priority})
@router.get("/tasks/new", response_class=HTMLResponse)
def task_new(request:Request, session:Session=Depends(get_session)):
    return render(request,"task_form.html", **task_form_context(session, task_form_values()))
@router.post("/tasks/new")
async def task_create(request:Request, session:Session=Depends(get_session)):
    f=await data(request); values=task_form_values(f)
    try:
        title=text(f.get("title",""),"Title"); description=f.get("description",""); priority=choice(f.get("priority","medium"),{"low","medium","high"},"priority"); due_at=local_datetime(f.get("due_at",""),"Due date"); recurrence=choice(f.get("recurrence","none"),{"none","daily","weekly","monthly"},"recurrence"); recurrence_until=local_datetime(f.get("recurrence_until",""),"Recurrence limit")
        linked_commitments=[row(session,Commitment,i) for i in ids(f.getlist("commitment_ids"))]; linked_contacts=[row(session,Contact,i) for i in ids(f.getlist("contact_ids"))]; linked_notes=[row(session,Note,i) for i in ids(f.getlist("note_ids"))]
        task=Task(title=title,description=description,priority=priority,due_at=due_at,recurrence=recurrence,recurrence_until=recurrence_until)
        task.commitments=linked_commitments; task.contacts=linked_contacts; task.notes=linked_notes
        session.add(task); session.commit()
    except (HTTPException, ValueError) as e:
        session.rollback()
        if not client_error(e): raise
        return render(request,"task_form.html", error=error_text(e), status=422, **task_form_context(session, values))
    return redirect("/tasks","Task created")
@router.get("/tasks/{ident}/edit", response_class=HTMLResponse)
def task_edit(ident:int, request:Request, session:Session=Depends(get_session)):
    task=row(session,Task,ident)
    return render(request,"task_form.html", **task_form_context(session, task_form_values(task=task), task=task))
@router.post("/tasks/{ident}/edit")
async def task_update(ident:int,request:Request,session:Session=Depends(get_session)):
    f=await data(request); values=task_form_values(f); task=row(session,Task,ident)
    try:
        title=text(f.get("title",""),"Title"); description=f.get("description",""); priority=choice(f.get("priority","medium"),{"low","medium","high"},"priority"); due_at=local_datetime(f.get("due_at",""),"Due date"); recurrence=choice(f.get("recurrence","none"),{"none","daily","weekly","monthly"},"recurrence"); recurrence_until=local_datetime(f.get("recurrence_until",""),"Recurrence limit")
        linked_commitments=[row(session,Commitment,i) for i in ids(f.getlist("commitment_ids"))]; linked_contacts=[row(session,Contact,i) for i in ids(f.getlist("contact_ids"))]; linked_notes=[row(session,Note,i) for i in ids(f.getlist("note_ids"))]
        task.title=title; task.description=description; task.priority=priority; task.due_at=due_at; task.recurrence=recurrence; task.recurrence_until=recurrence_until
        task.commitments=linked_commitments; task.contacts=linked_contacts; task.notes=linked_notes
        session.commit()
    except (HTTPException, ValueError) as e:
        session.rollback()
        if not client_error(e): raise
        return render(request,"task_form.html", error=error_text(e), status=422, **task_form_context(session, values, task=task))
    return redirect("/tasks","Task updated")
@router.post("/tasks/{ident}/complete")
def task_complete(ident:int,session:Session=Depends(get_session)):
    complete_task(session,row(session,Task,ident)); session.commit(); return redirect("/tasks","Task completed")
@router.post("/tasks/{ident}/postpone")
async def task_postpone(ident:int,request:Request,session:Session=Depends(get_session)):
    f=await data(request); task=row(session,Task,ident); raw=f.get("due_at","")
    try:
        task.due_at=local_datetime(raw,"New due date",True); session.commit()
    except HTTPException as e:
        session.rollback()
        return render(request,"task_form.html", error=error_text(e), status=422, **task_form_context(session, task_form_values(task=task), task=task, postpone_due_at=raw))
    return redirect("/tasks","Task postponed")

def overlaps(session, starts, duration, omit=None):
    if not duration:return []
    end=starts+timedelta(minutes=duration); candidates=session.scalars(select(Commitment).where(Commitment.duration_minutes.is_not(None),Commitment.status=="scheduled")).all()
    return [c for c in candidates if c.id != omit and c.starts_at < end and c.starts_at+timedelta(minutes=c.duration_minutes)>starts]
@router.get("/commitments",response_class=HTMLResponse)
def commitments(request:Request,session:Session=Depends(get_session)): return render(request,"commitments.html",commitments=session.scalars(select(Commitment).order_by(Commitment.starts_at)).all())
@router.get("/commitments/new",response_class=HTMLResponse)
def commitment_new(request:Request,session:Session=Depends(get_session)):
    return render(request,"commitment_form.html", **commitment_form_context(session, commitment_form_values()))
async def save_commitment(session, f, obj=None):
    try:
        title=text(f.get("title",""),"Title"); kind=choice(f.get("kind","other"),{"meeting","other"},"kind"); starts=local_datetime(f.get("starts_at",""),"Start time",True)
        raw=f.get("duration_minutes","").strip()
        if raw:
            try: duration=int(raw)
            except ValueError: raise HTTPException(422,"Duration must be a whole number of minutes")
        else: duration=None
        if duration is not None and duration<=0: raise HTTPException(422,"Duration must be positive")
        location=f.get("location",""); attendees=f.get("attendees",""); notes=f.get("notes","")
        linked_contacts=[row(session,Contact,i) for i in ids(f.getlist("contact_ids"))]; linked_tasks=[row(session,Task,i) for i in ids(f.getlist("task_ids"))]
        if obj is None: obj=Commitment(); session.add(obj)
        obj.title=title; obj.kind=kind; obj.starts_at=starts; obj.duration_minutes=duration; obj.location=location; obj.attendees=attendees; obj.notes=notes
        obj.contacts=linked_contacts; obj.tasks=linked_tasks; session.flush()
        warnings=overlaps(session,starts,duration,obj.id); session.commit(); return warnings
    except (HTTPException, ValueError):
        raise
@router.post("/commitments/new")
async def commitment_create(request:Request,session:Session=Depends(get_session)):
    f=await data(request)
    try: warnings=await save_commitment(session, f)
    except (HTTPException,ValueError) as e:
        session.rollback()
        if not client_error(e): raise
        values=commitment_form_values(f)
        return render(request,"commitment_form.html", error=error_text(e), status=422, **commitment_form_context(session, values))
    return redirect("/commitments", "Saved with overlap warning" if warnings else "Commitment created")
@router.get("/commitments/{ident}/edit",response_class=HTMLResponse)
def commitment_edit(ident:int,request:Request,session:Session=Depends(get_session)):
    commitment=row(session,Commitment,ident)
    return render(request,"commitment_form.html", **commitment_form_context(session, commitment_form_values(commitment=commitment), commitment=commitment))
@router.post("/commitments/{ident}/edit")
async def commitment_update(ident:int,request:Request,session:Session=Depends(get_session)):
    commitment=row(session,Commitment,ident); f=await data(request)
    try: warnings=await save_commitment(session, f, commitment)
    except (HTTPException,ValueError) as e:
        session.rollback()
        if not client_error(e): raise
        values=commitment_form_values(f)
        return render(request,"commitment_form.html", error=error_text(e), status=422, **commitment_form_context(session, values, commitment=commitment))
    return redirect("/commitments", "Saved with overlap warning" if warnings else "Commitment updated")
@router.post("/commitments/{ident}/cancel")
def commitment_cancel(ident:int,session:Session=Depends(get_session)): row(session,Commitment,ident).status="cancelled";session.commit();return redirect("/commitments","Commitment cancelled")
@router.post("/commitments/{ident}/complete")
def commitment_complete(ident:int,session:Session=Depends(get_session)): row(session,Commitment,ident).status="completed";session.commit();return redirect("/commitments","Commitment completed")

@router.get("/contacts",response_class=HTMLResponse)
def contacts(request:Request,session:Session=Depends(get_session)): return render(request,"contacts.html",contacts=session.scalars(select(Contact).order_by(Contact.name)).all())
@router.get("/contacts/new",response_class=HTMLResponse)
def contact_new(request:Request): return render(request,"contact_form.html",contact=None,values=contact_values())
async def save_contact(f,session,obj=None):
    try:
        name=text(f.get("name",""),"Name"); email=f.get("email",""); phone=f.get("phone",""); organization=f.get("organization",""); role=f.get("role",""); relationship_context=f.get("relationship_context","")
        if obj is None: obj=Contact(); session.add(obj)
        obj.name=name; obj.email=email; obj.phone=phone; obj.organization=organization; obj.role=role; obj.relationship_context=relationship_context; session.commit()
    except (HTTPException,ValueError):
        raise
@router.post("/contacts/new")
async def contact_create(request:Request,session:Session=Depends(get_session)):
    f=await data(request)
    try: await save_contact(f,session)
    except (HTTPException,ValueError) as e:
        session.rollback()
        if not client_error(e): raise
        values=contact_values(f)
        return render(request,"contact_form.html", contact=None, values=values, error=error_text(e), status=422)
    return redirect("/contacts","Contact created")
@router.get("/contacts/{ident}/edit",response_class=HTMLResponse)
def contact_edit(ident:int,request:Request,session:Session=Depends(get_session)):
    contact=row(session,Contact,ident); return render(request,"contact_form.html",contact=contact,values=contact_values(contact=contact))
@router.post("/contacts/{ident}/edit")
async def contact_update(ident:int,request:Request,session:Session=Depends(get_session)):
    contact=row(session,Contact,ident); f=await data(request)
    try: await save_contact(f,session,contact)
    except (HTTPException,ValueError) as e:
        session.rollback()
        if not client_error(e): raise
        values=contact_values(f)
        return render(request,"contact_form.html", contact=contact, values=values, error=error_text(e), status=422)
    return redirect("/contacts","Contact updated")
@router.post("/contacts/{ident}/delete")
def contact_delete(ident:int,request:Request,session:Session=Depends(get_session)):
    c=row(session,Contact,ident)
    if c.tasks or c.commitments or c.notes:
        return render(request,"contacts.html", contacts=session.scalars(select(Contact).order_by(Contact.name)).all(), error="Contact must be unlinked before deletion", status=422)
    session.delete(c);session.commit();return redirect("/contacts","Contact deleted")

@router.get("/notes",response_class=HTMLResponse)
def notes(request:Request,session:Session=Depends(get_session)): return render(request,"notes.html",notes=session.scalars(select(Note).order_by(Note.updated_at.desc())).all())
@router.get("/notes/new",response_class=HTMLResponse)
def note_new(request:Request,session:Session=Depends(get_session)): return render(request,"note_form.html", **note_form_context(session, note_values()))
async def save_note(f,session,obj=None):
    try:
        title=f.get("title",""); content=text(f.get("content",""),"Content"); kind=choice(f.get("kind","general"),{"general","preparation","follow_up"},"note kind")
        commitment=form_row(session,Commitment,f.get("commitment_id",""),"meeting")
        linked_tasks=[row(session,Task,i) for i in ids(f.getlist("task_ids"))]; linked_contacts=[row(session,Contact,i) for i in ids(f.getlist("contact_ids"))]
        if obj is None: obj=Note();session.add(obj)
        obj.title=title;obj.content=content;obj.kind=kind;obj.commitment=commitment;obj.tasks=linked_tasks;obj.contacts=linked_contacts;session.commit()
    except (HTTPException,ValueError):
        raise
@router.post("/notes/new")
async def note_create(request:Request,session:Session=Depends(get_session)):
    f=await data(request)
    try: await save_note(f,session)
    except (HTTPException,ValueError) as e:
        session.rollback()
        if not client_error(e): raise
        values=note_values(f)
        return render(request,"note_form.html", error=error_text(e), status=422, **note_form_context(session, values))
    return redirect("/notes","Note created")
@router.get("/notes/{ident}/edit",response_class=HTMLResponse)
def note_edit(ident:int,request:Request,session:Session=Depends(get_session)):
    note=row(session,Note,ident); return render(request,"note_form.html", **note_form_context(session, note_values(note=note), note=note))
@router.post("/notes/{ident}/edit")
async def note_update(ident:int,request:Request,session:Session=Depends(get_session)):
    note=row(session,Note,ident); f=await data(request)
    try:await save_note(f,session,note)
    except (HTTPException,ValueError) as e:
        session.rollback()
        if not client_error(e): raise
        values=note_values(f)
        return render(request,"note_form.html", error=error_text(e), status=422, **note_form_context(session, values, note=note))
    return redirect("/notes","Note updated")

@router.get("/inbox",response_class=HTMLResponse)
def inbox(request:Request,session:Session=Depends(get_session)):return render(request,"inbox.html",items=session.scalars(select(InboxItem).order_by(InboxItem.updated_at.desc())).all(),process_item_id=None,process_values={})
@router.get("/inbox/new",response_class=HTMLResponse)
def inbox_new(request:Request):return render(request,"inbox_form.html",item=None,values={"content":""})
@router.post("/inbox/new")
async def inbox_create(request:Request,session:Session=Depends(get_session)):
    f=await data(request)
    try:item=InboxItem(content=text(f.get("content",""),"Content"));session.add(item);session.commit()
    except (HTTPException,ValueError) as e:
        session.rollback()
        return render(request,"inbox_form.html", item=None, values={"content":f.get("content","")}, error=error_text(e), status=422)
    return redirect("/inbox","Inbox item captured")
@router.get("/inbox/{ident}/edit",response_class=HTMLResponse)
def inbox_edit(ident:int,request:Request,session:Session=Depends(get_session)):
    item=row(session,InboxItem,ident); return render(request,"inbox_form.html",item=item,values={"content":item.content})
@router.post("/inbox/{ident}/edit")
async def inbox_update(ident:int,request:Request,session:Session=Depends(get_session)):
    item=row(session,InboxItem,ident); f=await data(request)
    try: item.content=text(f.get("content",""),"Content");session.commit()
    except (HTTPException,ValueError) as e:
        session.rollback()
        return render(request,"inbox_form.html", item=item, values={"content":f.get("content","")}, error=error_text(e), status=422)
    return redirect("/inbox","Inbox item updated")
@router.post("/inbox/{ident}/process")
async def inbox_process(ident:int,request:Request,session:Session=Depends(get_session)):
    f=await data(request); item=row(session,InboxItem,ident); item_id=item.id
    process_values={"processed_type":f.get("processed_type","task"),"title":f.get("title",""),"due_at":f.get("due_at",""),"remind_at":f.get("remind_at","")}
    if item.status!="pending":
        return render(request,"inbox.html", items=session.scalars(select(InboxItem).order_by(InboxItem.updated_at.desc())).all(), process_item_id=item_id, process_values=process_values, error="Only pending items may be processed", status=422)
    try:
        kind=choice(f.get("processed_type",""),{"task","note","reminder"},"processing type")
        title=f.get("title","").strip() or item.content
        if kind=="task": created=Task(title=text(title,"Title"),description=item.content,priority=choice(f.get("priority","medium"),{"low","medium","high"},"priority"),due_at=local_datetime(f.get("due_at",""),"Due date"))
        elif kind=="note":created=Note(title=f.get("title",""),content=item.content)
        else:created=Reminder(title=text(title,"Title"),remind_at=local_datetime(f.get("remind_at",""),"Reminder time",True))
        session.add(created);session.flush();item.status="processed";item.processed_type=kind;item.processed_id=created.id;session.commit()
    except (HTTPException,ValueError) as e:
        session.rollback()
        return render(request,"inbox.html", items=session.scalars(select(InboxItem).order_by(InboxItem.updated_at.desc())).all(), process_item_id=item_id, process_values=process_values, error=error_text(e), status=422)
    return redirect("/inbox",f"Processed as {kind}")
@router.post("/inbox/{ident}/dismiss")
def inbox_dismiss(ident:int,session:Session=Depends(get_session)):row(session,InboxItem,ident).status="dismissed";session.commit();return redirect("/inbox","Inbox item dismissed")

@router.get("/reminders",response_class=HTMLResponse)
def reminders(request:Request,session:Session=Depends(get_session)):return render(request,"reminders.html",reminders=session.scalars(select(Reminder).order_by(Reminder.remind_at)).all(),snooze_values={})
@router.get("/reminders/new",response_class=HTMLResponse)
def reminder_new(request:Request,session:Session=Depends(get_session)):return render(request,"reminder_form.html",tasks=session.scalars(select(Task)).all(),commitments=session.scalars(select(Commitment)).all(),values=reminder_values())
@router.post("/reminders/new")
async def reminder_create(request:Request,session:Session=Depends(get_session)):
    f=await data(request); values=reminder_values(f)
    try:
        title=text(f.get("title",""),"Title"); remind_at=local_datetime(f.get("remind_at",""),"Reminder time",True)
        tid=f.get("task_id","");cid=f.get("commitment_id","")
        if tid and cid:raise HTTPException(422,"A reminder can link to only one record")
        task=form_row(session,Task,tid,"task"); commitment=form_row(session,Commitment,cid,"commitment")
        session.add(Reminder(title=title,remind_at=remind_at,task_id=task.id if task else None,commitment_id=commitment.id if commitment else None));session.commit()
    except (HTTPException,ValueError) as e:
        session.rollback()
        if not client_error(e): raise
        return render(request,"reminder_form.html", tasks=session.scalars(select(Task)).all(), commitments=session.scalars(select(Commitment)).all(), values=values, error=error_text(e), status=422)
    return redirect("/reminders","Reminder created")
@router.post("/reminders/{ident}/acknowledge")
async def reminder_ack(ident:int,request:Request,session:Session=Depends(get_session)):
    f=await data(request); row(session,Reminder,ident).status="acknowledged";session.commit();return redirect("/reminders","Reminder acknowledged",next_url(f))
@router.post("/reminders/{ident}/dismiss")
async def reminder_dismiss(ident:int,request:Request,session:Session=Depends(get_session)):
    f=await data(request); row(session,Reminder,ident).status="dismissed";session.commit();return redirect("/reminders","Reminder dismissed",next_url(f))
@router.post("/reminders/{ident}/snooze")
async def reminder_snooze(ident:int,request:Request,session:Session=Depends(get_session)):
    f=await data(request); reminder=row(session,Reminder,ident)
    try:
        reminder.remind_at=local_datetime(f.get("remind_at",""),"New reminder time",True); reminder.status="snoozed"; session.commit()
    except HTTPException as e:
        session.rollback()
        if not client_error(e): raise
        return render(request,"reminders.html", reminders=session.scalars(select(Reminder).order_by(Reminder.remind_at)).all(), snooze_values={reminder.id:f.get("remind_at","")}, error=error_text(e), status=422)
    return redirect("/reminders","Reminder snoozed",next_url(f))

@router.get("/search",response_class=HTMLResponse)
def search(request:Request,q:str="",type:str="",session:Session=Depends(get_session)):
    allowed={"task":Task,"commitment":Commitment,"contact":Contact,"note":Note,"reminder":Reminder,"inbox":InboxItem};
    if type and type not in allowed:raise HTTPException(422,"Invalid search type")
    results=[]
    for label,cls in allowed.items():
        if type and type!=label:continue
        columns={Task:[Task.title,Task.description],Commitment:[Commitment.title,Commitment.location,Commitment.notes],Contact:[Contact.name,Contact.email,Contact.organization,Contact.relationship_context],Note:[Note.title,Note.content],Reminder:[Reminder.title],InboxItem:[InboxItem.content]}[cls]
        if q.strip():
            condition=or_(*[col.ilike(f"%{q.strip()}%") for col in columns]);records=session.scalars(select(cls).where(condition)).all()
            results += [(label,r, f"/{'inbox' if label=='inbox' else label+'s'}/{r.id}/edit") for r in records]
    return render(request,"search.html",q=q,type=type,results=results)
@router.post("/seed/reset")
def seed_reset(session:Session=Depends(get_session)):reset_samples(session);return redirect("/","Sample data reset")
