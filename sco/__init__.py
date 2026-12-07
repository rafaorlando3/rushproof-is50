"""SCO-native extraction adapter for the InterSystems #50 Holiday Rush proof."""

from .client import (
    AtelierConfig,
    AtelierSQLClient,
    SC_DATA_SCHEMA,
    SCONativeError,
    SCOSchemaError,
    build_sc_data_queries,
)
from .extract import (
    OmissionRecord,
    build_snapshot_from_records,
    extract_snapshot_from_csv_dir,
    extract_snapshot_from_sco,
)

__all__ = [
    "AtelierConfig",
    "AtelierSQLClient",
    "OmissionRecord",
    "SC_DATA_SCHEMA",
    "SCONativeError",
    "SCOSchemaError",
    "build_sc_data_queries",
    "build_snapshot_from_records",
    "extract_snapshot_from_csv_dir",
    "extract_snapshot_from_sco",
]
