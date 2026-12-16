CREATE TABLE product_api_keys (
  id TEXT PRIMARY KEY NOT NULL,
  label TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  audience TEXT NOT NULL,
  operations TEXT NOT NULL,
  owner_id TEXT NOT NULL REFERENCES users(id),
  created_at BIGINT NOT NULL,
  expires_at BIGINT NOT NULL,
  revoked_at BIGINT
);
CREATE INDEX product_api_keys_created ON product_api_keys(created_at);
CREATE FUNCTION product_api_keys_owner_ineligible_fn() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.role <> 'superadmin' OR NEW.deactivated_at IS NOT NULL THEN
    UPDATE product_api_keys SET revoked_at=CAST(EXTRACT(EPOCH FROM clock_timestamp())*1000 AS BIGINT)
    WHERE owner_id=NEW.id AND revoked_at IS NULL;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER product_api_keys_owner_ineligible AFTER UPDATE OF role,deactivated_at ON users
FOR EACH ROW EXECUTE FUNCTION product_api_keys_owner_ineligible_fn();
