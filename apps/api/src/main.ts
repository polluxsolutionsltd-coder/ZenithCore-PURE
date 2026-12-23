import { createServer } from "./server.js";
import { migrate } from "./db/migrate.js";
import { waitForDb } from "./db/index.js";
import { unsafeSettings } from "./lib/config.js";
import { startContractAlerts } from "./modules/contracts/contracts.service.js";
import { startHrAlerts } from "./modules/payroll/payroll.more.js";
import { startOutbox } from "./modules/messaging/outbox.service.js";
import { purgeAccessLog, startAccessLog } from "./modules/security/sessions.service.js";
import { startServiceDesk } from "./modules/helpdesk/servicedesk.service.js";
import { startWebhooks } from "./modules/integration/reference.service.js";
import { expiryReminders } from "./modules/security/pki.service.js";

const port = Number(process.env.PORT ?? 8080);

const problems = unsafeSettings();
if (problems.length) {
  console.error("Refusing to start in production:\n - " + problems.join("\n - "));
  process.exit(1);
}
await waitForDb({ log: m => console.warn(m) }); // the database may still be starting (reboot, container start)
await migrate({ quiet: true });
createServer().listen(port, () => console.log(`ZenithCore FMIS API on http://localhost:${port}`));
startContractAlerts(); // guarantees about to lapse, overdue milestones and contracts: once a day per subject
startHrAlerts(); // contract ends before the next pay run: once per employee and date
startOutbox(); // emails and SMS through the government gateways (sandbox in the demonstration)
startAccessLog(); // the access trail, written in small batches
const daily = () => {
  purgeAccessLog().catch(e => console.error("access log retention:", e?.message ?? e));
  expiryReminders().catch(e => console.error("certificate reminders:", e?.message ?? e)); // TLS, VPN, 802.1X … expiring (GS 1.5.14)
};
setTimeout(daily, 60_000).unref();
setInterval(daily, 24 * 3600_000).unref();
startServiceDesk(); // service-desk reminders and escalations (GS 1.6.1)
startWebhooks(); // reference-data changes and events to subscribed systems (GS 1.5.5)
