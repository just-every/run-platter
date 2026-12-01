-- The original automation rules table was excluded by portability policy.
-- Keep that exclusion for older archives and expose the settings under a new name.
ALTER TABLE p_automation_rules RENAME TO p_automation_rule_settings;
