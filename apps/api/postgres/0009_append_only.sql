-- Match SQLite journal guarantees: existing records can never be changed or deleted.
CREATE FUNCTION reject_ticket_history_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'ticket history is append-only' USING ERRCODE = 'P0001';
END;
$$;
CREATE TRIGGER ticket_history_no_update BEFORE UPDATE ON ticket_history
  FOR EACH ROW EXECUTE FUNCTION reject_ticket_history_change();
CREATE TRIGGER ticket_history_no_delete BEFORE DELETE ON ticket_history
  FOR EACH ROW EXECUTE FUNCTION reject_ticket_history_change();

CREATE FUNCTION reject_security_event_change() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'security log is append-only' USING ERRCODE = 'P0001';
END;
$$;
CREATE TRIGGER security_events_no_update BEFORE UPDATE ON security_events
  FOR EACH ROW EXECUTE FUNCTION reject_security_event_change();
CREATE TRIGGER security_events_no_delete BEFORE DELETE ON security_events
  FOR EACH ROW EXECUTE FUNCTION reject_security_event_change();
