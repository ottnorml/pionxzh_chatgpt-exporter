import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const page = vi.hoisted(() => ({
    fetch: vi.fn<typeof fetch>(),
    history: {
        pushState: vi.fn(),
        replaceState: vi.fn(),
    },
    addEventListener: vi.fn(),
}))

vi.mock('vite-plugin-monkey/dist/client', () => ({ unsafeWindow: page }))
vi.mock('../src/page', () => ({
    isTemporaryChat: () => new URLSearchParams(location.search).get('temporary-chat') === 'true',
}))

const originalFetch = page.fetch
const originalPushState = page.history.pushState
const originalReplaceState = page.history.replaceState

const temporaryUrl = 'https://chatgpt.com/?temporary-chat=true'
const normalUrl = 'https://chatgpt.com/'
const endpoint = '/backend-api/f/conversation'

function navigate(url: string) {
    vi.stubGlobal('location', new URL(url))
}

function response(id: string) {
    return new Response(`data: ${JSON.stringify({ conversation_id: id })}\n\n`)
}

function deferredResponse() {
    let resolve!: (value: Response) => void
    const promise = new Promise<Response>((done) => {
        resolve = done
    })
    return { promise, resolve }
}

async function settle() {
    // Let the response observer and its cloned stream finish reading.
    await new Promise<void>(resolve => setTimeout(resolve, 20))
}

beforeEach(() => {
    vi.resetModules()
    page.fetch = originalFetch
    page.history.pushState = originalPushState
    page.history.replaceState = originalReplaceState
    page.fetch.mockReset()
    page.history.pushState.mockReset()
    page.history.replaceState.mockReset()
    page.addEventListener.mockReset()
    page.history.pushState.mockImplementation((_state, _unused, url?: string) => {
        if (url) navigate(new URL(url, location.href).href)
    })
    page.history.replaceState.mockImplementation((_state, _unused, url?: string) => {
        if (url) navigate(new URL(url, location.href).href)
    })
    navigate(temporaryUrl)
})

afterEach(() => {
    vi.unstubAllGlobals()
})

describe('temporary conversation identity', () => {
    it('records an ID from the first temporary conversation', async () => {
        const { getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        page.fetch.mockResolvedValueOnce(response('synthetic-a'))
        watchTemporaryChatId()

        await page.fetch(endpoint)
        await vi.waitFor(() => expect(getTemporaryChatId()).toBe('synthetic-a'))
    })

    it('invalidates an old ID when leaving and returning to temporary mode', async () => {
        const { checkIfTemporaryChatIsExportable, getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        page.fetch.mockResolvedValueOnce(response('synthetic-a'))
        watchTemporaryChatId()

        await page.fetch(endpoint)
        await vi.waitFor(() => expect(getTemporaryChatId()).toBe('synthetic-a'))
        page.history.pushState(null, '', normalUrl)
        page.history.pushState(null, '', temporaryUrl)

        expect(getTemporaryChatId()).toBeNull()
        expect(checkIfTemporaryChatIsExportable()).toBe(false)
    })

    it('invalidates an old ID on a same-url history navigation', async () => {
        const { checkIfTemporaryChatIsExportable, getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        page.fetch.mockResolvedValueOnce(response('synthetic-a'))
        watchTemporaryChatId()

        await page.fetch(endpoint)
        await vi.waitFor(() => expect(getTemporaryChatId()).toBe('synthetic-a'))
        page.history.pushState({ key: 'synthetic-new' }, '', temporaryUrl)

        expect(getTemporaryChatId()).toBeNull()
        expect(checkIfTemporaryChatIsExportable()).toBe(false)
    })

    it('rejects a delayed response from an earlier request', async () => {
        const { getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        const earlier = deferredResponse()
        page.fetch.mockReturnValueOnce(earlier.promise)
        page.fetch.mockResolvedValueOnce(response('synthetic-b'))
        watchTemporaryChatId()

        const pending = page.fetch(endpoint)
        await page.fetch(endpoint)
        await vi.waitFor(() => expect(getTemporaryChatId()).toBe('synthetic-b'))
        earlier.resolve(response('synthetic-a'))
        await pending
        await settle()

        expect(getTemporaryChatId()).toBe('synthetic-b')
    })

    it('rejects a response arriving after leaving temporary mode', async () => {
        const { checkIfTemporaryChatIsExportable, getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        const earlier = deferredResponse()
        page.fetch.mockReturnValueOnce(earlier.promise)
        watchTemporaryChatId()

        const pending = page.fetch(endpoint)
        page.history.pushState(null, '', normalUrl)
        earlier.resolve(response('synthetic-a'))
        await pending
        await settle()
        page.history.pushState(null, '', temporaryUrl)

        expect(getTemporaryChatId()).toBeNull()
        expect(checkIfTemporaryChatIsExportable()).toBe(false)
    })

    it('does not expose the previous ID while a new request is unresolved', async () => {
        const { checkIfTemporaryChatIsExportable, getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        const next = deferredResponse()
        page.fetch.mockResolvedValueOnce(response('synthetic-a'))
        page.fetch.mockReturnValueOnce(next.promise)
        watchTemporaryChatId()

        await page.fetch(endpoint)
        await vi.waitFor(() => expect(getTemporaryChatId()).toBe('synthetic-a'))
        const pending = page.fetch(endpoint)
        const idWhilePending = getTemporaryChatId()
        const exportableWhilePending = checkIfTemporaryChatIsExportable()
        next.resolve(response('synthetic-b'))
        await pending
        await vi.waitFor(() => expect(getTemporaryChatId()).toBe('synthetic-b'))

        expect(idWhilePending).toBeNull()
        expect(exportableWhilePending).toBe(false)
    })

    it('invalidates on a same-url replaceState', async () => {
        const { getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        page.fetch.mockResolvedValueOnce(response('synthetic-a'))
        watchTemporaryChatId()

        await page.fetch(endpoint)
        await vi.waitFor(() => expect(getTemporaryChatId()).toBe('synthetic-a'))
        page.history.replaceState({ key: 'synthetic-new' }, '', temporaryUrl)

        expect(getTemporaryChatId()).toBeNull()
    })

    it.each(['popstate', 'hashchange', 'pagehide'])('invalidates on %s', async (event) => {
        const { getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        page.fetch.mockResolvedValueOnce(response('synthetic-a'))
        watchTemporaryChatId()

        await page.fetch(endpoint)
        await vi.waitFor(() => expect(getTemporaryChatId()).toBe('synthetic-a'))
        const listener = page.addEventListener.mock.calls.find(([name]) => name === event)?.[1]
        expect(listener).toBeTypeOf('function')
        listener()

        expect(getTemporaryChatId()).toBeNull()
    })

    it('does not replace a newer capture with a delayed stream chunk', async () => {
        const { getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        let controller!: ReadableStreamDefaultController<Uint8Array>
        const delayed = new Response(new ReadableStream<Uint8Array>({
            start(value) {
                controller = value
            },
        }))
        const reader = delayed.body!.getReader()
        vi.spyOn(delayed.body!, 'getReader').mockReturnValue(reader)
        const cancelled = vi.spyOn(reader, 'cancel')
        const older = new Response('synthetic stream')
        const cloned = vi.spyOn(older, 'clone').mockReturnValue(delayed)
        page.fetch.mockResolvedValueOnce(older)
        page.fetch.mockResolvedValueOnce(response('synthetic-b'))
        watchTemporaryChatId()

        await page.fetch(endpoint)
        await vi.waitFor(() => expect(cloned).toHaveBeenCalledTimes(1))
        await page.fetch(endpoint)
        await vi.waitFor(() => expect(getTemporaryChatId()).toBe('synthetic-b'))
        controller.enqueue(new TextEncoder().encode('data: {"conversation_id":"synthetic-a"}\n\n'))
        controller.close()
        await vi.waitFor(() => expect(cancelled).toHaveBeenCalledTimes(1))

        expect(getTemporaryChatId()).toBe('synthetic-b')
    })

    it('preserves the native rejected fetch promise without exposing an old ID', async () => {
        const { getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        page.fetch.mockResolvedValueOnce(response('synthetic-a'))
        watchTemporaryChatId()
        await page.fetch(endpoint)
        await vi.waitFor(() => expect(getTemporaryChatId()).toBe('synthetic-a'))

        const failed = Promise.reject(new Error('synthetic network failure'))
        originalFetch.mockReturnValueOnce(failed)
        const result = page.fetch(endpoint)
        expect(result).toBe(failed)
        await expect(result).rejects.toThrow('synthetic network failure')

        expect(getTemporaryChatId()).toBeNull()
    })

    it('does not capture an ID from a failed HTTP response', async () => {
        const { getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        page.fetch.mockResolvedValueOnce(new Response('data: {"conversation_id":"synthetic-a"}\n\n', { status: 403 }))
        watchTemporaryChatId()

        await page.fetch(endpoint)
        await settle()

        expect(getTemporaryChatId()).toBeNull()
    })

    it('ignores a matching path on another origin', async () => {
        const { getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        const external = response('synthetic-a')
        const cloned = vi.spyOn(external, 'clone')
        page.fetch.mockResolvedValueOnce(external)
        watchTemporaryChatId()

        await page.fetch('https://example.invalid/backend-api/f/conversation')
        await settle()

        expect(cloned).not.toHaveBeenCalled()
        expect(getTemporaryChatId()).toBeNull()
    })

    it('does not interrupt startup if a fetch hook cannot be installed', async () => {
        const { getTemporaryChatId, watchTemporaryChatId } = await import('../src/temporaryChat')
        const descriptor = Object.getOwnPropertyDescriptor(page, 'fetch')!
        const log = vi.spyOn(console, 'error').mockImplementation(() => {})
        Object.defineProperty(page, 'fetch', {
            configurable: true,
            get: () => originalFetch,
            set: () => { throw new Error('synthetic read-only fetch') },
        })
        try {
            expect(() => watchTemporaryChatId()).not.toThrow()
            expect(page.fetch).toBe(originalFetch)
            expect(getTemporaryChatId()).toBeNull()
        }
        finally {
            Object.defineProperty(page, 'fetch', descriptor)
            log.mockRestore()
        }
    })
})
