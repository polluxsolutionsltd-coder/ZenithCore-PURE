-- Leave by the Syrian rules in the RFP (section 3.10.6): kinds with their own limits (hourly leave,
-- administrative leave by years of service, unpaid leave capped over a career, once-only marriage
-- and Hajj leave, bereavement, sick, maternity and extended maternity, nursing hour), the supporting
-- document each needs, and an approval chain that depends on the kind and the length of the leave
-- (line manager, deputy minister, assistant minister, minister).

ALTER TABLE leave_requests ADD COLUMN steps JSONB NOT NULL DEFAULT '[]';
ALTER TABLE leave_requests ADD COLUMN current_step INT;
ALTER TABLE leave_requests ADD COLUMN hours NUMERIC(4,2);
ALTER TABLE leave_requests ADD COLUMN document JSONB;
ALTER TABLE leave_requests ADD COLUMN details JSONB;
ALTER TABLE leave_requests ADD COLUMN converted_from TEXT;

-- the title of a ministry approver decides which steps of a chain they sign
ALTER TABLE users ADD COLUMN approval_title TEXT CHECK (approval_title IN ('MINISTER','DEPUTY_MINISTER','ASSISTANT_MINISTER'));
ALTER TABLE users ADD CONSTRAINT users_approval_title_role CHECK (approval_title IS NULL OR role = 'MINISTRY_APPROVER');

-- hourly and nursing leave are counted in hours, not days
ALTER TABLE leave_requests DROP CONSTRAINT leave_requests_days_check;
ALTER TABLE leave_requests ADD CONSTRAINT leave_requests_days_check CHECK (days >= 0);
