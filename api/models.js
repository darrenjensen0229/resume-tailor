// Vercel Function adapter: every /api/* route shares one Web-standard handler (server/api.js).
import { handleApi } from '../server/api.js';

const handler = (request) => handleApi(request, process.env);
export { handler as GET, handler as POST };
