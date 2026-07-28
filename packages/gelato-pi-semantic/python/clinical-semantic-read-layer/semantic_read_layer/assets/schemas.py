from __future__ import annotations

MEDICATION_ASSET_PACK_VERSION = "medication_semantic_asset_pack_v1"

DRUG_NAME_TO_RXCUI_COLUMNS = [
    "normalized_drug_name",
    "raw_drug_name_pattern",
    "rxnorm_rxcui",
    "rxnorm_tty",
    "rxnorm_name",
    "mapping_method",
    "confidence",
    "review_status",
    "asset_source",
    "asset_version",
    "license_reference",
    "reproducibility_note",
]

RXCUI_TO_ATC_COLUMNS = [
    "rxnorm_rxcui",
    "atc_code",
    "atc_name",
    "atc_level",
    "bridge_source",
    "bridge_version",
    "selection_policy",
    "asset_source",
    "asset_version",
    "license_reference",
    "reproducibility_note",
]

MEDICATION_ASSET_SCHEMAS = {
    "curated_drug_name_to_rxcui": DRUG_NAME_TO_RXCUI_COLUMNS,
    "drug_name_to_rxcui": DRUG_NAME_TO_RXCUI_COLUMNS,
    "ndc_to_rxcui": ["normalized_code", "rxnorm_rxcui"],
    "rxcui_to_atc": RXCUI_TO_ATC_COLUMNS,
}

ALLOWED_DRUG_NAME_MAPPING_METHODS = {"exact_curated", "alias_curated", "manual_reviewed"}
ALLOWED_DRUG_NAME_CONFIDENCE = {"exact", "reviewed"}
ALLOWED_REVIEW_STATUS = {"approved", "blocked", "needs_review"}
ELIGIBLE_REVIEW_STATUS = "approved"
ALLOWED_ATC_LEVELS = {"ATC_L3", "ATC_L4"}
ALLOWED_ONE_TO_MANY_SELECTION_POLICIES = {"sort_by_atc_level_code_name_choose_first", "emit_all_distinct_atc_l3_l4"}
