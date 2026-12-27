import asyncio
import secrets
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import auth, check, checker, db, pairs, scanner, subnets, survey, switches
from .models import Lab

MAX_PLAN = 5_000_000
FRONTEND = Path(__file__).resolve().parents[2] / "frontend" / "dist"


@asynccontextmanager
async def lifespan(_: FastAPI):
    db.init()
    switches.load()
    pairs.load()
    tasks = [asyncio.create_task(checker.run()), asyncio.create_task(switches.run()), asyncio.create_task(pairs.run())]
    yield
    await survey.stop()
    await scanner.stop()
    for task in tasks:
        task.cancel()
    await asyncio.gather(*tasks, return_exceptions=True)


app = FastAPI(title="LabMap", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


class NewPassword(BaseModel):
    password: Annotated[str, Field(min_length=8, max_length=200)]


class Login(BaseModel):
    password: Annotated[str, Field(max_length=200)]


class SaveLab(BaseModel):
    rev: int
    doc: Lab


class ScanRequest(BaseModel):
    cidr: Annotated[str, Field(max_length=200)] = ""


class SurveyRequest(BaseModel):
    # One or more SNMP communities, separated by spaces. Without any, those of the switches followed already are used.
    community: Annotated[str, Field(max_length=300)] = ""


class SwitchLogin(BaseModel):
    community: Annotated[str, Field(min_length=1, max_length=100)]


class Auto(BaseModel):
    auto: bool


class HostPatch(BaseModel):
    hidden: bool


@app.get("/api/session")
def session(request: Request):
    return {"setup": auth.is_set_up(), "loggedIn": auth.is_logged_in(request)}


@app.post("/api/setup")
def setup(body: NewPassword, request: Request, response: Response):
    if not auth.set_first_password(body.password):
        raise HTTPException(409, "A password is already set")
    auth.start_session(request, response)


@app.post("/api/login")
def login(body: Login, request: Request, response: Response):
    auth.check_password(body.password, request.client.host if request.client else "")
    auth.start_session(request, response)


@app.post("/api/logout")
def logout(request: Request, response: Response):
    auth.end_session(request, response)


api = APIRouter(prefix="/api", dependencies=[Depends(auth.require_login)])


@api.get("/lab")
def get_lab():
    rev, doc = db.load_lab()
    return {"rev": rev, "doc": doc}


@api.put("/lab")
def put_lab(body: SaveLab):
    rev = db.save_lab(body.rev, body.doc.model_dump())
    if rev is None:
        raise HTTPException(409, "The lab was changed in another window")
    if rev > body.rev + 1:
        # This save has undone what the switches changed meanwhile
        if check.auto():
            switches.read_again_soon()
        else:
            switches.put_back()
    return {"rev": rev}


@api.post("/plans")
async def add_plan(request: Request):
    """The map of a floor, as a JPEG: the browser makes one of any picture."""
    image = b""
    async for part in request.stream():
        image += part
        if len(image) > MAX_PLAN:
            raise HTTPException(413, "That picture is too large")
    if not image.startswith(b"\xff\xd8\xff"):
        raise HTTPException(400, "That is not a picture LabMap can use")
    plan_id = secrets.token_hex(8)
    await asyncio.to_thread(db.add_plan, plan_id, image)
    return {"id": plan_id}


@api.get("/plans/{plan_id}")
def get_plan(plan_id: str):
    image = db.plan(plan_id)
    if image is None:
        raise HTTPException(404, "No such map")
    return Response(image, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=31536000, immutable", "X-Content-Type-Options": "nosniff"})


@api.get("/status")
async def status():
    return {i: {k: v for k, v in s.items() if k != "target"} for i, s in list(checker.statuses.items())}


@api.get("/pairs")
def pair_states():
    return pairs.state()


@api.get("/check")
def check_state():
    return check.state()


@api.post("/check")
async def check_now():
    try:
        await check.check()
    except RuntimeError as e:
        raise HTTPException(409, str(e)) from e
    return await asyncio.to_thread(check.state)


@api.put("/check")
def keep_checking(body: Auto):
    check.set_auto(body.auto)
    return check.state()


@api.get("/sync")
def sync_state():
    return switches.state()


async def _read_switch(device_id: str) -> dict:
    _, doc = await asyncio.to_thread(db.load_lab)
    target = (await asyncio.to_thread(switches.targets, doc)).get(device_id)
    if not target:
        raise HTTPException(404, "No such switch")
    await switches.sync(device_id, *target)
    return await asyncio.to_thread(switches.state)


@api.put("/switches/{device_id}")
async def connect_switch(device_id: str, body: SwitchLogin):
    _, doc = await asyncio.to_thread(db.load_lab)
    if not any(d["id"] == device_id for d in doc["devices"]):
        raise HTTPException(404, "No such device")
    await asyncio.to_thread(db.set_switch, device_id, body.community)
    return await _read_switch(device_id)


@api.post("/switches/{device_id}/read")
async def read_switch(device_id: str):
    return await _read_switch(device_id)


@api.delete("/switches/{device_id}")
def disconnect_switch(device_id: str):
    db.set_switch(device_id, None)
    return switches.state()


@api.get("/scan")
def scan_state():
    return scanner.state | {"subnets": subnets.stored()}


@api.post("/scan")
async def scan_start(body: ScanRequest):
    try:
        scanner.start(body.cidr)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    except RuntimeError as e:
        raise HTTPException(409, str(e)) from e
    return scan_state()


@api.delete("/scan")
async def scan_stop():
    await scanner.stop()
    return await asyncio.to_thread(scan_state)


@api.get("/survey")
def survey_state():
    return survey.state()


@api.post("/survey")
async def survey_start(body: SurveyRequest):
    try:
        survey.start(body.community.split())
    except RuntimeError as e:
        raise HTTPException(409, str(e)) from e
    return await asyncio.to_thread(survey.state)


@api.delete("/survey")
async def survey_stop():
    await survey.stop()
    return await asyncio.to_thread(survey.state)


@api.get("/discovered")
def discovered():
    return db.list_discovered()


@api.patch("/discovered/{host_id}")
def patch_discovered(host_id: int, body: HostPatch):
    if not db.set_hidden(host_id, body.hidden):
        raise HTTPException(404, "No such host")


app.include_router(api)
if FRONTEND.is_dir():
    app.mount("/", StaticFiles(directory=FRONTEND, html=True))
