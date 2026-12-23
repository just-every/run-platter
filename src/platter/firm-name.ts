import branding from '#platter-branding'
import type { Bindings } from '../auth.server'
import { firm } from './code-mail'
import { businessSettings } from './door/business'

/** The company's own name, or nothing while neither setup nor Business has given one. */
export const companyName = async (env: Bindings): Promise<string> =>
 firm || String(await businessSettings(env).resolve('display_name', ''))

/** The name at the top of a client's page: the application's own, or the company name Business sent while setup's name stands. */
export const firmName = async (env: Bindings): Promise<string> => await companyName(env) || branding.name
