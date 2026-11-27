"""Pydantic schemas for Product API."""
from pydantic import BaseModel, Field
from typing import Optional
from datetime import datetime


class ProductBase(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    sku: Optional[str] = Field(None, max_length=100)
    default_unit: str = Field(..., min_length=1, max_length=20)
    default_supplier_id: Optional[int] = None


class ProductCreate(ProductBase):
    pass


class ProductUpdate(BaseModel):
    name: Optional[str] = Field(None, min_length=1, max_length=200)
    sku: Optional[str] = Field(None, max_length=100)
    default_unit: Optional[str] = Field(None, min_length=1, max_length=20)
    default_supplier_id: Optional[int] = None


class ProductResponse(ProductBase):
    id: int
    created_at: datetime
    updated_at: datetime

    model_config = {"from_attributes": True}


class ProductListItem(BaseModel):
    id: int
    name: str
    sku: Optional[str] = None
    default_unit: str
    default_supplier_id: Optional[int] = None

    model_config = {"from_attributes": True}
