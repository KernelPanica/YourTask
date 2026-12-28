-- Existing rows are first observations at coverage start, not historical join dates.
CREATE TABLE membership_history_coverage (id INTEGER PRIMARY KEY CHECK(id=1),started_at BIGINT NOT NULL);
INSERT INTO membership_history_coverage(id,started_at) VALUES(1,(EXTRACT(EPOCH FROM clock_timestamp())*1000)::BIGINT);
CREATE TABLE membership_history (id BIGSERIAL PRIMARY KEY,kind TEXT NOT NULL CHECK(kind IN ('team','guild')),group_id TEXT NOT NULL,user_id TEXT NOT NULL,at BIGINT NOT NULL,event TEXT NOT NULL CHECK(event IN ('present','join','leave')));
CREATE INDEX membership_history_person ON membership_history(user_id,kind,group_id,at,id);
CREATE INDEX membership_history_group ON membership_history(kind,group_id,user_id,at,id);
INSERT INTO membership_history(kind,group_id,user_id,at,event) SELECT 'team',team_id,user_id,(SELECT started_at FROM membership_history_coverage WHERE id=1),'present' FROM feature_team_members;
INSERT INTO membership_history(kind,group_id,user_id,at,event) SELECT 'guild',guild_id,user_id,(SELECT started_at FROM membership_history_coverage WHERE id=1),'present' FROM guild_members;
CREATE FUNCTION record_membership_history() RETURNS TRIGGER LANGUAGE plpgsql AS $$
DECLARE previous_group TEXT; next_group TEXT; event_at BIGINT := (EXTRACT(EPOCH FROM clock_timestamp())*1000)::BIGINT;
BEGIN
 IF TG_OP<>'INSERT' THEN previous_group:=to_jsonb(OLD)->>TG_ARGV[1]; END IF;
 IF TG_OP<>'DELETE' THEN next_group:=to_jsonb(NEW)->>TG_ARGV[1]; END IF;
 IF TG_OP='UPDATE' AND previous_group IS NOT DISTINCT FROM next_group AND OLD.user_id IS NOT DISTINCT FROM NEW.user_id THEN RETURN NEW; END IF;
 IF TG_OP<>'INSERT' THEN INSERT INTO membership_history(kind,group_id,user_id,at,event) VALUES(TG_ARGV[0],previous_group,OLD.user_id,event_at,'leave'); END IF;
 IF TG_OP<>'DELETE' THEN INSERT INTO membership_history(kind,group_id,user_id,at,event) VALUES(TG_ARGV[0],next_group,NEW.user_id,event_at,'join'); END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER membership_team_history AFTER INSERT OR UPDATE OR DELETE ON feature_team_members FOR EACH ROW EXECUTE FUNCTION record_membership_history('team','team_id');
CREATE TRIGGER membership_guild_history AFTER INSERT OR UPDATE OR DELETE ON guild_members FOR EACH ROW EXECUTE FUNCTION record_membership_history('guild','guild_id');
