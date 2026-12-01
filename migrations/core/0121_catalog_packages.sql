ALTER TABLE p_priced_catalog ADD COLUMN bundle_components TEXT NOT NULL DEFAULT '[]'
  CHECK(json_valid(bundle_components) AND json_type(bundle_components)='array');
