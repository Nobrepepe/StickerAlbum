import { net, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { resolve, sep } from 'node:path'

export const MEDIA_SCHEME = 'media'

/** Must run before app "ready". */
export function registerMediaScheme(): void {
  protocol.registerSchemesAsPrivileged([
    {
      scheme: MEDIA_SCHEME,
      privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
    }
  ])
}

/**
 * Serves files under the media root to the renderer as
 * `media://local/<relative path>`. Anything resolving outside the root is
 * refused — publication media is user-imported content and must never grant
 * filesystem reach.
 */
export function installMediaProtocol(mediaRoot: string): void {
  const root = resolve(mediaRoot)
  protocol.handle(MEDIA_SCHEME, (request) => {
    const url = new URL(request.url)
    const relative = decodeURIComponent(url.pathname).replace(/^\/+/, '')
    const target = resolve(root, relative)
    if (target !== root && !target.startsWith(root + sep)) {
      return new Response('Forbidden', { status: 403 })
    }
    return net.fetch(pathToFileURL(target).toString())
  })
}

/** Renderer-facing URL for a file stored under the media root. */
export function mediaUrl(relativePath: string): string {
  const clean = relativePath.split(/[\\/]/).map(encodeURIComponent).join('/')
  return `${MEDIA_SCHEME}://local/${clean}`
}
