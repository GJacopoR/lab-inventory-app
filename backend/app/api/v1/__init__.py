"""API v1 router aggregation."""
from fastapi import APIRouter

from app.api.v1.auth import router as auth_router
from app.api.v1.health import router as health_router
from app.api.v1.inventory import router as inventory_router
from app.api.v1.lots import router as lots_router
from app.api.v1.movements import router as movements_router
from app.api.v1.documents import router as documents_router
from app.api.v1.products import router as products_router
from app.api.v1.recipes import preparations_router, router as recipes_router
from app.api.v1.suppliers import router as suppliers_router
from app.api.v1.traceability import router as traceability_router

api_router = APIRouter(prefix="/api/v1")
api_router.include_router(auth_router)
api_router.include_router(health_router)
api_router.include_router(suppliers_router)
api_router.include_router(products_router)
api_router.include_router(lots_router)
api_router.include_router(movements_router)
api_router.include_router(documents_router)
api_router.include_router(inventory_router)
api_router.include_router(recipes_router)
api_router.include_router(preparations_router)
api_router.include_router(traceability_router)