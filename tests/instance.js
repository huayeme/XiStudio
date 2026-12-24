import { agentRuntime } from '../source/adapter/runtime.js';
import { startSite } from '../source/backend/server.js';

await agentRuntime(process.argv[2]);
const site = await startSite(process.argv[2]);
process.on('disconnect', () => site.close());
process.send(site.address().port);
