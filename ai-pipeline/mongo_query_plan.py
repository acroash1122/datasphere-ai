from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field


FieldName = Annotated[str, Field(min_length=1, max_length=255)]


class MongoFilter(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    field: FieldName
    operator: Literal["eq", "gt", "gte", "lt", "lte"] = "eq"
    value: str | int | float | bool


class MongoQueryPlan(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True)

    collection: FieldName
    operation: Literal["count", "sum"]
    measure_field: FieldName | None = None
    group_by: FieldName | None = None
    time_bucket: Literal["month"] | None = None
    filters: list[MongoFilter] = Field(default_factory=list, max_length=5)
    sort: Literal["asc", "desc"] | None = None
    limit: int | None = Field(default=None, ge=1, le=100)
