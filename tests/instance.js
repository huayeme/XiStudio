import { startSite } from '../source/backend/server.js';

const site = await startSite(process.argv[2]);
process.on('disconnect', () => site.close());
process.send(site.address().port);
