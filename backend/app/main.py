import asyncio
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Annotated

from fastapi import APIRouter, Depends, FastAPI, HTTPException, Request, Response
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from . import auth, checker, db, scanner
from .models import Lab

FRONTEND = Path(__file__).resolve().parents[2] / "frontend" / "dist"


@asynccontextmanager
async def lifespan(_: FastAPI):
    db.init()
    task = asyncio.create_task(checker.run())
    yield
    await scanner.stop()
    task.cancel()
    await asyncio.gather(task, return_exceptions=True)


app = FastAPI(title="LabMap", lifespan=lifespan, docs_url=None, redoc_url=None, openapi_url=None)


class NewPassword(BaseModel):
    password: Annotated[str, Field(min_length=8, max_length=200)]


class Login(BaseModel):
    password: Annotated[str, Field(max_length=200)]


class SaveLab(BaseModel):
    rev: int
    doc: Lab


class ScanRequest(BaseModel):
    cidr: Annotated[str, Field(max_length=200)]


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
    return {"rev": rev}


@api.get("/status")
async def status():
    return {i: {k: v for k, v in s.items() if k != "target"} for i, s in list(checker.statuses.items())}


@api.get("/scan")
async def scan_state():
    return scanner.state


@api.get("/networks")
async def networks():
    return await scanner.networks()


@api.post("/scan")
async def scan_start(body: ScanRequest):
    try:
        scanner.start(body.cidr)
    except ValueError as e:
        raise HTTPException(400, str(e)) from e
    except RuntimeError as e:
        raise HTTPException(409, str(e)) from e
    return scanner.state


@api.delete("/scan")
async def scan_stop():
    await scanner.stop()
    return scanner.state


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
