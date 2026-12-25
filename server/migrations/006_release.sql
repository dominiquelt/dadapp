-- The day the car was handed back to the customer. A claim is closed exactly when it is set, so there
-- is no separate status that could disagree with it. Clearing it reopens the claim.
ALTER TABLE claims ADD COLUMN released_on TEXT CHECK (released_on IS date(released_on));
