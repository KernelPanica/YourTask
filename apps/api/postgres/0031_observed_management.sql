-- Reporting evidence only. A change of manager never grants or revokes access here.
CREATE TABLE management_history (id BIGSERIAL PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('team','guild')),group_id TEXT NOT NULL,user_id TEXT NOT NULL,at BIGINT NOT NULL,event TEXT NOT NULL CHECK(event IN ('present','join','leave')));
CREATE INDEX management_history_person ON management_history(user_id,kind,group_id,at,id);
INSERT INTO management_history(kind,group_id,user_id,at,event) SELECT 'team',id,pm_id,(EXTRACT(EPOCH FROM clock_timestamp())*1000)::BIGINT,'present' FROM feature_teams WHERE pm_id IS NOT NULL;
INSERT INTO management_history(kind,group_id,user_id,at,event) SELECT 'guild',id,lead_id,(EXTRACT(EPOCH FROM clock_timestamp())*1000)::BIGINT,'present' FROM guilds WHERE lead_id IS NOT NULL;
CREATE FUNCTION observe_management() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE
  manager_before TEXT;
  manager_after TEXT;
  recorded BIGINT := (EXTRACT(EPOCH FROM clock_timestamp())*1000)::BIGINT;
BEGIN
  IF TG_OP <> 'INSERT' THEN manager_before := to_jsonb(OLD)->>TG_ARGV[1]; END IF;
  IF TG_OP <> 'DELETE' THEN manager_after := to_jsonb(NEW)->>TG_ARGV[1]; END IF;
  IF manager_before IS NOT DISTINCT FROM manager_after THEN RETURN NULL; END IF;
  IF manager_before IS NOT NULL THEN
    INSERT INTO management_history(kind,group_id,user_id,at,event) VALUES(TG_ARGV[0],OLD.id,manager_before,recorded,'leave');
  END IF;
  IF manager_after IS NOT NULL THEN
    INSERT INTO management_history(kind,group_id,user_id,at,event) VALUES(TG_ARGV[0],NEW.id,manager_after,recorded,'join');
  END IF;
  RETURN NULL;
END;
$$;
CREATE TRIGGER observe_team_manager AFTER INSERT OR DELETE OR UPDATE OF pm_id ON feature_teams FOR EACH ROW EXECUTE FUNCTION observe_management('team','pm_id');
CREATE TRIGGER observe_guild_manager AFTER INSERT OR DELETE OR UPDATE OF lead_id ON guilds FOR EACH ROW EXECUTE FUNCTION observe_management('guild','lead_id');
