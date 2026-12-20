import { unsafeWindow } from 'vite-plugin-monkey/dist/client'
import { isTemporaryChat } from './page'

/** The endpoint that streams a message exchange back to the page. */
const CONVERSATION_STREAM_PATH = '/backend-api/f/conversation'
const DATA_PREFIX = 'data:'
/** Give up if the id has not shown up in the first chunks of the stream. */
const MAX_SCAN_LENGTH = 200_000

interface TemporaryCapture {
    href: string
    id: string | null
}

// Each stream owns a separate capture. Invalidating it also invalidates any
// outstanding observer, even if navigation returns to the same URL.
let currentCapture: TemporaryCapture | null = null

function invalidateCapture() {
    currentCapture = null
}

function getCurrentCapture() {
    if (currentCapture && (!isTemporaryChat() || currentCapture.href !== location.href)) invalidateCapture()
    return currentCapture
}

export function getTemporaryChatId() {
    return getCurrentCapture()?.id ?? null
}

/**
 * Mirrors `checkIfConversationStarted`: a temporary chat can only be exported
 * once its current capture has an id.
 */
export function checkIfTemporaryChatIsExportable() {
    return !isTemporaryChat() || getTemporaryChatId() !== null
}

declare const exportFunction: <T extends (...args: never[]) => unknown>(func: T, context: object) => T

function toPage<T extends (...args: never[]) => unknown>(func: T): T {
    return typeof exportFunction === 'function' ? exportFunction(func, unsafeWindow) : func
}

/**
 * Observe successful history mutations, including same-URL navigation. Also
 * invalidate on traversal and page lifecycle events. If these hooks cannot be
 * installed, do not capture an ID that we cannot safely invalidate.
 */
function watchNavigation() {
    const history = unsafeWindow.history
    const wrapHistory = (original: History['pushState']) => toPage(function (this: History, ...args: Parameters<History['pushState']>) {
        const result = original.apply(this, args)
        invalidateCapture()
        return result
    })
    history.pushState = wrapHistory(history.pushState)
    history.replaceState = wrapHistory(history.replaceState)

    const invalidate = toPage(invalidateCapture)
    unsafeWindow.addEventListener('popstate', invalidate)
    unsafeWindow.addEventListener('hashchange', invalidate)
    unsafeWindow.addEventListener('pagehide', invalidate)
}

/**
 * Temporary chats are absent from history and their ID is announced in the
 * reply stream. Capture only the current request's ID, never message content.
 */
export function watchTemporaryChatId() {
    const originalFetch = unsafeWindow.fetch

    const logObserverError = (error: unknown) => {
        console.error('[Exporter] Failed to observe the temporary chat response', error)
    }

    let ignoreFetchFailure: () => void
    try {
        ignoreFetchFailure = toPage(() => {})
        watchNavigation()
    }
    catch (error) {
        invalidateCapture()
        logObserverError(error)
        return
    }

    const patchedFetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        let capture: TemporaryCapture | null = null
        try {
            getCurrentCapture()
            if (isTemporaryChat()) {
                const url = new URL(typeof input === 'string' ? input : 'url' in input ? input.url : input.href, location.href)
                if (url.origin === location.origin && url.pathname === CONVERSATION_STREAM_PATH) {
                    capture = { href: location.href, id: null }
                    currentCapture = capture
                }
            }
        }
        catch (error) {
            logObserverError(error)
        }

        // Preserve the original receiver, Promise and failure behavior.
        const response = originalFetch.call(unsafeWindow, input, init)

        if (capture) {
            const requestCapture = capture
            try {
                const observeResponse = toPage((value: Response) => {
                    try {
                        if (getCurrentCapture() !== requestCapture || !value.ok || !value.body) return
                        readConversationId(value.clone()).then((id) => {
                            if (getCurrentCapture() === requestCapture) requestCapture.id = id
                        }).catch(logObserverError)
                    }
                    catch (error) {
                        logObserverError(error)
                    }
                })
                // Firefox requires callbacks callable from the page's realm.
                response.then(observeResponse, ignoreFetchFailure)
            }
            catch (error) {
                logObserverError(error)
            }
        }

        return response
    }

    // Workaround for Firefox sandboxing breaking ChatGPT's native fetch calls.
    try {
        unsafeWindow.fetch = toPage(patchedFetch)
    }
    catch (error) {
        invalidateCapture()
        logObserverError(error)
    }
}

async function readConversationId(response: Response) {
    const reader = response.body?.getReader()
    if (!reader) return null

    const decoder = new TextDecoder()
    let buffer = ''
    let scanned = 0

    try {
        while (scanned < MAX_SCAN_LENGTH) {
            const { done, value } = await reader.read()
            if (done) break

            const chunk = decoder.decode(value, { stream: true })
            scanned += chunk.length
            buffer += chunk

            // Hold back the trailing partial line until the next chunk.
            const lines = buffer.split('\n')
            buffer = lines.pop() ?? ''

            const conversationId = findConversationId(lines)
            if (conversationId) return conversationId
        }
    }
    catch (error) {
        console.error('[Exporter] Failed to read the temporary chat id', error)
    }
    finally {
        // Release the copy. Cancelling one branch of a teed stream leaves the
        // branch the page is reading alone. Don't await it: the promise only
        // settles once the page's branch is done with the stream too.
        reader.cancel().catch(() => {})
    }
    return null
}

/**
 * Read the id off the stream's own events. Only the `conversation_id` field is
 * taken; the message content the events carry is never inspected or kept.
 */
function findConversationId(lines: string[]): string | null {
    for (const line of lines) {
        if (!line.startsWith(DATA_PREFIX)) continue

        const payload = line.slice(DATA_PREFIX.length).trim()
        if (!payload || payload === '[DONE]') continue

        try {
            const { conversation_id: conversationId } = JSON.parse(payload)
            if (typeof conversationId === 'string') return conversationId
        }
        catch {
            // Not every event in the stream carries a JSON payload.
        }
    }

    return null
}
