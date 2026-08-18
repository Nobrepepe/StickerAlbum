/** The shipped template library and profile overrides, loaded once. */

import templatesJson from '../../../game_data/sticker_templates.json'
import profilesJson from '../../../game_data/character_profiles.json'
import { TemplateLibrary } from './templates'
import { ProfileResolver, parseOverrides } from './profiles'

let library: TemplateLibrary | null = null
let resolver: ProfileResolver | null = null

export function defaultLibrary(): TemplateLibrary {
  if (library === null) library = TemplateLibrary.fromRaw(templatesJson)
  return library
}

export function defaultResolver(): ProfileResolver {
  if (resolver === null) resolver = new ProfileResolver(parseOverrides(profilesJson))
  return resolver
}
