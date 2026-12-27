import { Router } from 'express';
import { Pool } from 'pg';
import { registerUploadRoutes } from './upload';
import { registerListingRoutes } from './listing';
import { registerFolderRoutes } from './folders';
import { registerVersionRoutes } from './versions';
import { registerArchiveRoutes } from './archive';
import { registerChunkRoutes } from './chunks';
import { registerFileInfoRoutes } from './info';
import { registerFileMutationRoutes } from './mutations';

export default function filesRouter(pool: Pool): Router {
  const router = Router();
  registerUploadRoutes(router, pool);
  registerListingRoutes(router, pool);
  registerFolderRoutes(router, pool);
  registerVersionRoutes(router, pool);
  registerArchiveRoutes(router, pool);
  registerChunkRoutes(router, pool);
  registerFileInfoRoutes(router, pool);
  registerFileMutationRoutes(router, pool);
  return router;
}

export { createDownloadRouter } from './download';
export { createStreamRouter } from './stream';
export { createOnlyOfficeRouter } from './onlyoffice';
export { createPluginPreviewTokenRouter } from './pluginPreviewTokens';
export { createPluginPreviewFileRouter } from './pluginPreviewFiles';
