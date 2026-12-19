// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('sentinel-js', () => ({ default: { on: vi.fn() } }))
vi.mock('../src/api', () => ({ fetchConversation: vi.fn() }))
vi.mock('../src/temporaryChat', () => ({ watchTemporaryChatId: vi.fn() }))
vi.mock('../src/ui/Menu', () => ({ Menu: () => null }))
vi.mock('../src/utils/utils', () => ({ onloadSafe: (callback: () => void) => callback() }))
vi.mock('../src/i18n', () => ({}))
vi.mock('vite-plugin-monkey/dist/client', () => ({ unsafeWindow: {} }))

const sidebar = `
    <nav>
        <div data-app-action-sidebar-scroll></div>
        <div id="footer"><button aria-haspopup="menu"></button></div>
    </nav>
    <div data-app-navigation-rail>
        <div><button aria-haspopup="menu"></button></div>
    </div>
`
const share = `
    <div role="presentation">
        <div class="w-full"><div><div class="flex w-full" id="share"></div></div></div>
    </div>
`
const shareRoute = '/share/00000000-0000-0000-0000-000000000001'

function navigate(path: string) {
    vi.stubGlobal('location', new URL(path, 'https://chatgpt.com'))
}

function countRoots(selector = 'body') {
    return document.querySelectorAll(`${selector} .ce-root`).length
}

beforeEach(() => {
    vi.resetModules()
    vi.useFakeTimers()
    navigate(shareRoute)
})

afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    document.body.innerHTML = ''
    document.querySelector('#sentinel-css')?.remove()
})

describe('share page menu mounts', () => {
    it('keeps the signed-in sidebar and rail when the legacy share mount is absent', async () => {
        document.body.innerHTML = sidebar

        await import('../src/main')

        expect(countRoots('#footer')).toBe(1)
        expect(countRoots('[data-app-navigation-rail]')).toBe(1)
        expect(countRoots()).toBe(2)
        vi.advanceTimersByTime(2000)
        expect(countRoots()).toBe(2)
    })

    it('keeps the legacy share mount without a navigation shell', async () => {
        document.body.innerHTML = share

        await import('../src/main')

        expect(countRoots('#share')).toBe(1)
        expect(countRoots()).toBe(1)
    })

    it('keeps both mount types on share pages and reconciles them on SPA navigation', async () => {
        document.body.innerHTML = sidebar + share

        await import('../src/main')

        expect(countRoots()).toBe(3)
        expect(countRoots('#share')).toBe(1)

        navigate('/c/00000000-0000-0000-0000-000000000002')
        vi.advanceTimersByTime(1000)
        expect(countRoots()).toBe(2)
        expect(countRoots('#share')).toBe(0)

        navigate(shareRoute)
        vi.advanceTimersByTime(1000)
        expect(countRoots()).toBe(3)

        document.body.setAttribute('data-time-format', '24')
        navigate('/local/example')
        vi.advanceTimersByTime(1000)
        expect(countRoots()).toBe(0)
        expect(document.body.hasAttribute('data-time-format')).toBe(false)

        navigate(shareRoute)
        vi.advanceTimersByTime(1000)
        expect(countRoots()).toBe(3)
    })
})

describe('Dot page menu mounts', () => {
    it('reconciles mounts when navigating into and out of a Dot conversation', async () => {
        navigate('/settings')
        document.body.innerHTML = sidebar

        await import('../src/main')
        expect(countRoots()).toBe(0)

        navigate('/dots/example-dot')
        vi.advanceTimersByTime(1000)
        expect(countRoots('#footer')).toBe(1)
        expect(countRoots('[data-app-navigation-rail]')).toBe(1)
        expect(countRoots()).toBe(2)

        navigate('/dots/claim-email')
        vi.advanceTimersByTime(1000)
        expect(countRoots()).toBe(0)

        navigate('/dots/example-dot')
        vi.advanceTimersByTime(1000)
        expect(countRoots()).toBe(2)
    })
})
