// Archive the current paper record and flag the desk to start a fresh $1,000 account on the next launch.
// Does not touch the backtest cache. Restart the LaunchAgent after running this so load() applies the reset.
import { archivePaper, writeResetFlag } from "../src/reset";
const now = Date.now();
const { dir, manifest } = archivePaper(now);
writeResetFlag(dir, now);
console.log(JSON.stringify({ ...manifest, flagWritten: true, launchedAtUK: new Date(now).toLocaleString("en-GB", { timeZone: "Europe/London" }) + " UK" }, null, 2));
