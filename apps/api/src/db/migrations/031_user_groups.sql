-- RFP 2.1.7: user groups and CRUD access profiles.
-- Three read-only roles: development partners (supervision of externally funded projects),
-- top government management (oversight) and super users (functional and technical support).
ALTER TABLE users DROP CONSTRAINT users_role_check;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN
  ('SPENDING_UNIT','MINISTRY_APPROVER','FIN_CONTROLLER','REGIONAL_TREASURY','TREASURY_HQ','ADMIN','AUDITOR',
   'REVENUE_OFFICER','HELPDESK','HR_OFFICER','BUDGET_DIRECTOR','ACCOUNTANT','PROCUREMENT_OFFICER','STORES_OFFICER','PENSION_OFFICER','DEBT_OFFICER','EMPLOYEE',
   'DEV_PARTNER','TOP_MANAGEMENT','SUPER_USER'));

-- the user groups of RFP 2.1.7, with the roles a member of each may hold
CREATE TABLE user_groups (
  code        TEXT PRIMARY KEY,
  name_en     TEXT NOT NULL, name_ar TEXT NOT NULL, name_fr TEXT NOT NULL,
  roles       TEXT[] NOT NULL,
  read_only   BOOLEAN NOT NULL DEFAULT false,
  sort        INT NOT NULL DEFAULT 0
);

-- named Create/Read/Update/Delete profiles by module; a profile only narrows what the role allows
CREATE TABLE access_profiles (
  code        TEXT PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z0-9_]{1,39}$'),
  name_en     TEXT NOT NULL, name_ar TEXT NOT NULL, name_fr TEXT NOT NULL,
  rights      JSONB NOT NULL,           -- {"hr": "CRU", "payroll": "R", "*": "R"}
  updated_by  TEXT NOT NULL,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE users ADD COLUMN user_group TEXT REFERENCES user_groups(code);
ALTER TABLE users ADD COLUMN access_profile TEXT REFERENCES access_profiles(code);

INSERT INTO user_groups (code, name_en, name_ar, name_fr, roles, read_only, sort) VALUES
 ('TOP_MANAGEMENT', 'Top government management', 'الإدارة الحكومية العليا', 'Haute direction de l’État', '{MINISTRY_APPROVER,TOP_MANAGEMENT}', false, 1),
 ('ACCOUNTING_OFFICE', 'Accounting office', 'مكتب المحاسبة', 'Bureau comptable', '{ACCOUNTANT,FIN_CONTROLLER,BUDGET_DIRECTOR}', false, 2),
 ('TREASURY_OFFICE', 'Treasury office', 'مكتب الخزينة', 'Bureau du Trésor', '{TREASURY_HQ,REGIONAL_TREASURY,REVENUE_OFFICER,DEBT_OFFICER}', false, 3),
 ('FIELD_OFFICE', 'Field office (service delivery units)', 'المكاتب الميدانية (وحدات تقديم الخدمات)', 'Bureau de terrain (unités de service)', '{SPENDING_UNIT,HR_OFFICER,PROCUREMENT_OFFICER,STORES_OFFICER,PENSION_OFFICER}', false, 4),
 ('PIU', 'Project implementation unit', 'وحدة تنفيذ المشاريع', 'Unité de mise en œuvre de projet', '{SPENDING_UNIT,PROCUREMENT_OFFICER,ACCOUNTANT}', false, 5),
 ('DEV_PARTNER', 'Development partner', 'شريك التنمية', 'Partenaire au développement', '{DEV_PARTNER}', true, 6),
 ('SUPER_USER', 'Super users (functional and technical support)', 'المستخدمون المتقدمون (الدعم الوظيفي والفني)', 'Super-utilisateurs (support fonctionnel et technique)', '{SUPER_USER,HELPDESK}', false, 7),
 ('CIVIL_SERVANT', 'Civil servants (self-service)', 'الموظفون (الخدمة الذاتية)', 'Fonctionnaires (libre-service)', '{EMPLOYEE}', false, 8),
 ('TECH_ADMIN', 'Database and technical administration', 'إدارة قواعد البيانات والإدارة الفنية', 'Administration technique et des bases de données', '{ADMIN}', false, 9),
 ('SECURITY_ADMIN', 'IT security and access control', 'أمن المعلومات والتحكم بالوصول', 'Sécurité informatique et contrôle d’accès', '{ADMIN,AUDITOR}', false, 10),
 ('NETWORK_ADMIN', 'Network management', 'إدارة الشبكات', 'Gestion du réseau', '{ADMIN}', false, 11),
 ('CONTROL', 'Control bodies (audit and inspection)', 'الجهات الرقابية (التدقيق والتفتيش)', 'Organes de contrôle (audit et inspection)', '{AUDITOR}', true, 12);

-- every existing account joins the first group that allows its role
UPDATE users u SET user_group = (SELECT g.code FROM user_groups g WHERE u.role = ANY(g.roles) ORDER BY g.sort LIMIT 1);
