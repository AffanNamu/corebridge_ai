-- Coding agent: a run can also stop to wait for the user's answer to an
-- ask_user question (multiple choice), not only for an approval.
alter table public.aro_agent_checkpoints drop constraint if exists aro_agent_checkpoints_status_check;
alter table public.aro_agent_checkpoints add constraint aro_agent_checkpoints_status_check
  check (status in ('running', 'awaiting_confirmation', 'awaiting_input', 'paused', 'completed', 'failed'));
