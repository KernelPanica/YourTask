-- Existing tester/customer rows and order are retained; the role relation already permits multiple people.
ALTER TABLE tickets ADD COLUMN review_policy TEXT NOT NULL DEFAULT 'any' CHECK (review_policy IN ('any','all'));
