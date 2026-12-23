// Reviewed PandaDoc sources and undo history are business custody; unfinished uploads stay local.
// Native receipt requests and allocations retain custody without granting execution.
// Immutable template learning results and decision references are history, never execution grants.
// Reviewed Proposify source facts and fixed-page lineage are business history, never execution grants.
// SMS assent and suppression are business history; invitation and sender authority stay local.
// Sender notice events are business history; their local execution grant is excluded.
// Business settings, signed policy, agent decisions and Business agent identities belong to this installation.
// agent_door_standing_approvals holds the owner's lasting yes to a kind of client email. It names no client, so erasing one keeps it, and a restored copy asks again.
// Auth identities retain approval authors. Credentials, invitations and messages stay local.
export default {
 product: 'proposals/platter',
 includeTables: ['oa_operators','oa_bootstrap','oa_invitation_cancellations'],
 excludeTables: ['agent_door_%','bs_%','p_door_keys','p_followup_changes','p_agent_deliveries','p_discovery_operations','p_booking_sources','p_public_signing_links','p_hosted_sms_authority','p_hosted_signing','p_invitation_languages','p_crm_provider_reviews','p_payment_failure_authority','p_drive_oauth','p_reminder_dispatch_lock','p_renewal_notice_authority','p_xero_reviews','p_xero_execution','p_crm_card_secrets','p_crm_sync_reviews','p_crm_draft_reviews','p_completion_authority','p_document_upload_chunks','p_document_uploads','p_archive_dispatch_lock','p_archive_authority','p_archive_job_authority','p_rest_keys','p_webhook_secrets','p_tracking_challenges','p_tracking_transport','p_tracking_authority','p_collaboration_authority','p_collaboration_routes','p_replaced_links','p_watcher_authority','p_sms_authority','p_crm_outcome_authority','p_sender_notice_authority','p_notification_outbox','p_notification_authority','p_notification_route_authority','p_reminder_authority','p_reminder_transport','p_mail_reply_keys','p_mailbox_oauth','p_member_invitations','p_connection_secrets','p_sales_connection','p_withdrawn_links','p_question_reply_keys','p_expiry_clock','p_guard','p_agent_keys','p_shares','p_mail','p_delivery_events','p_bounce_notice_transport','p_report_mail','rer_mail_event_receipts','rer_mail_event_states','p_sms_reenable_eligibility','p_sms_completion_authority','p_offline_invoice_visibility','p_offline_invoice_issue_authority','p_offline_invoice_authority'],
 requiredConfiguration: ['OWNER_EMAIL','SESSION_SECRET','SETUP_TOKEN','AUTH_ORIGIN','MAIL_PROVIDER','MAIL_FROM'],
}
