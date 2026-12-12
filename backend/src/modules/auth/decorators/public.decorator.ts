import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC = 'industrix:isPublic';
/** Opts a route out of user authentication (login, refresh, health, device ingestion). */
export const Public = () => SetMetadata(IS_PUBLIC, true);
