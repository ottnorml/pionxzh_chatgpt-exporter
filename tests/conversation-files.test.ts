import JSZip from 'jszip'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApiConversationWithId } from '../src/api'
import type { SkippedFile } from '../src/utils/conversationFiles'

const downloadFile = vi.hoisted(() => vi.fn())
const settings = vi.hoisted(() => ({ filesEnabled: false }))

// The userscript client touches `document` and constants read `location` at import time.
vi.mock('vite-plugin-monkey/dist/client', () => ({ unsafeWindow: {} }))
vi.stubGlobal('location', { href: 'https://chatgpt.com/' })
vi.stubGlobal('document', { cookie: '', documentElement: { lang: 'en' } })

vi.mock('../src/i18n', () => ({ default: { t: (key: string) => key } }))
vi.mock('../src/page', () => ({}))
vi.mock('../src/temporaryChat', () => ({}))
vi.mock('../src/utils/storage', () => ({
    ScriptStorage: { get: (key: string) => key === 'exporter:enable_files' ? settings.filesEnabled : null },
}))
vi.mock('../src/utils/download', async importOriginal => ({
    ...await importOriginal<typeof import('../src/utils/download')>(),
    downloadFile,
}))
vi.mock('../src/utils/imageCache', () => ({
    getCachedImage: async () => null,
    setCachedImage: async () => {},
}))
// Node has no FileReader
vi.mock('../src/utils/dom', async importOriginal => ({
    ...await importOriginal<typeof import('../src/utils/dom')>(),
    blobToDataURL: async () => 'data:application/octet-stream;base64,AAAA',
}))

/** Files in storage, by id. Sandbox paths point at them per message. */
const storage: Record<string, { name: string | null, body: string, type: string }> = {
    file_upload: { name: 'notes.pdf', body: 'pdf bytes', type: 'application/pdf' },
    file_report: { name: null, body: 'report v1', type: 'application/octet-stream' },
    file_report2: { name: null, body: 'report v2', type: 'application/octet-stream' },
}
const sandbox: Record<string, string> = {
    'm1 /mnt/data/report.docx': 'file_report',
    'm3 /mnt/data/report.docx': 'file_report2',
    'm1 /mnt/data/my report (final).docx': 'file_report',
}

function signed(id: string) {
    return Response.json({
        status: 'success',
        download_url: `https://chatgpt.com/backend-api/estuary/content?id=${id}&sig=x`,
        file_name: storage[id].name,
    })
}

const fetchMock = vi.fn(async (input: string) => {
    const url = new URL(input, 'https://chatgpt.com/')
    if (url.pathname === '/api/auth/session') return Response.json({ accessToken: 'token' })
    if (url.pathname.includes('/accounts/check')) return Response.json({ accounts: {} })
    if (url.pathname === '/backend-api/gizmos/g-p-test/conversations') {
        return Response.json({ items: [{ id: 'listed-chat' }], cursor: null })
    }

    const fileId = /\/files\/download\/([^/]+)$/.exec(url.pathname)?.[1]
    if (fileId) {
        if (fileId === 'file_forbidden') return new Response('{"detail":"Forbidden"}', { status: 403 })
        if (fileId === 'file_library') {
            return Response.json({
                status: 'success',
                download_url: '/api/library/files/libfile_test/project-content?file_id=file_library&disposition=attachment',
                file_name: 'notes.txt',
            })
        }
        return storage[fileId]
            ? signed(fileId)
            : Response.json({ status: 'error', error_code: 'file_not_found', error_message: null })
    }

    if (url.pathname.endsWith('/interpreter/download')) {
        expect(url.pathname).toBe('/backend-api/conversation/chat/interpreter/download')
        const id = sandbox[`${url.searchParams.get('message_id')} ${url.searchParams.get('sandbox_path')}`]
        return id
            ? signed(id)
            : Response.json({ status: 'error', error_code: 'ace_pod_expired', error_message: null })
    }

    if (url.pathname === '/api/library/files/libfile_test/project-content') {
        return new Response('library bytes', { headers: { 'content-type': 'text/plain' } })
    }

    if (url.pathname === '/backend-api/estuary/content') {
        const file = storage[url.searchParams.get('id')!]
        return new Response(file.body, { headers: { 'content-type': file.type } })
    }

    throw new Error(`unexpected fetch: ${input}`)
})
vi.stubGlobal('fetch', fetchMock)

const { fetchAttachmentFile, fetchConversationsPage } = await import('../src/api')
const { saveConversationFiles } = await import('../src/utils/conversationFiles')
const { exportAllToMarkdown } = await import('../src/exporter/markdown')
const { exportAllToJson } = await import('../src/exporter/json')

function message(id: string, role: string, parts: unknown[], metadata: object = {}) {
    return {
        id,
        author: { role },
        recipient: 'all',
        content: { content_type: 'text', parts },
        metadata,
    }
}

/** A prompt with an upload, then replies that link sandbox files */
function conversation(replies: string[], prompt = 'Summarize the attached file'): ApiConversationWithId {
    const messages = [
        message('m0', 'user', [prompt], {
            attachments: [
                { id: 'file_upload', name: 'notes.pdf', mime_type: 'application/pdf' },
                { id: 'file_photo', name: 'photo.png', mime_type: 'image/png' },
            ],
        }),
        ...replies.map((text, i) => message(`m${2 * i + 1}`, 'assistant', [text])),
    ]
    const mapping = Object.fromEntries(messages.map((msg, i) => [msg.id, {
        id: msg.id,
        parent: i === 0 ? null : messages[i - 1].id,
        children: i < messages.length - 1 ? [messages[i + 1].id] : [],
        message: msg,
    }]))
    return {
        id: 'chat',
        title: 'chat',
        create_time: 1,
        update_time: 2,
        current_node: messages.at(-1)!.id,
        mapping,
    } as unknown as ApiConversationWithId
}

function partOf(chat: ApiConversationWithId, id: string): string {
    return (chat.mapping[id].message!.content as { parts: string[] }).parts[0]
}

async function text(blob: Blob | undefined) {
    return blob ? blob.text() : undefined
}

describe('saveConversationFiles', () => {
    beforeEach(() => {
        fetchMock.mockClear()
    })

    it('saves uploads and generated files under their file id', async () => {
        const files = new Map<string, Blob>()
        const raw = conversation(['Here is [the report](sandbox:/mnt/data/report.docx).'])

        const result = await saveConversationFiles(raw, files)

        expect([...files.keys()].sort()).toEqual([
            'files/file_report/report.docx',
            'files/file_upload/notes.pdf',
        ])
        expect(await text(files.get('files/file_upload/notes.pdf'))).toBe('pdf bytes')
        expect(await text(files.get('files/file_report/report.docx'))).toBe('report v1')
        expect(partOf(result, 'm1')).toBe('Here is [the report](files/file_report/report.docx).')
        const attachments = result.mapping.m0.message!.metadata.attachments!
        expect(attachments[0].export_path).toBe('files/file_upload/notes.pdf')
        // Images go through the image setting
        expect(attachments[1].export_path).toBeUndefined()
        expect(raw.mapping.m0.message!.metadata.attachments![0].export_path).toBeUndefined()
    })

    it('passes conversation and project context and downloads relative library URLs', async () => {
        const raw = conversation([])
        raw.gizmo_id = 'g-p-project'
        raw.mapping.m0.message!.metadata.attachments![0].id = 'file_library'
        const files = new Map<string, Blob>()

        const result = await saveConversationFiles(raw, files)

        const request = fetchMock.mock.calls.map(([url]) => new URL(url, 'https://chatgpt.com/'))
            .find(url => url.pathname.endsWith('/files/download/file_library'))!
        expect(request.searchParams.get('check_context_scopes_for_conversation_id')).toBe('chat')
        expect(request.searchParams.get('gizmo_id')).toBe('g-p-project')
        expect(request.searchParams.get('download_intent')).toBe('false')
        expect(await text(files.get('files/file_library/notes.txt'))).toBe('library bytes')
        expect(result.mapping.m0.message!.metadata.attachments![0].export_path).toBe('files/file_library/notes.txt')
    })

    it('uses the project from the list for that conversation only', async () => {
        await fetchConversationsPage('g-p-test', 0, 20)
        await fetchAttachmentFile('file_upload', 'listed-chat')
        await fetchAttachmentFile('file_upload', 'other-chat')
        const requests = fetchMock.mock.calls.map(([url]) => new URL(url, 'https://chatgpt.com/'))
            .filter(url => url.pathname.endsWith('/files/download/file_upload'))
        expect(requests[0].searchParams.get('gizmo_id')).toBe('g-p-test')
        expect(requests[1].searchParams.has('gizmo_id')).toBe(false)
        expect(requests[1].searchParams.get('check_context_scopes_for_conversation_id')).toBe('other-chat')
    })

    it('retains the legacy request when no conversation id is available', async () => {
        await fetchAttachmentFile('file_upload')
        const request = fetchMock.mock.calls.map(([url]) => new URL(url, 'https://chatgpt.com/'))
            .find(url => url.pathname.endsWith('/files/download/file_upload'))!
        expect(request.searchParams.has('check_context_scopes_for_conversation_id')).toBe(false)
        expect(request.searchParams.get('inline')).toBe('false')
    })

    it('reports the HTTP status when an upload is forbidden', async () => {
        const raw = conversation([])
        raw.mapping.m0.message!.metadata.attachments![0].id = 'file_forbidden'
        const files = new Map<string, Blob>()
        const skipped: SkippedFile[] = []
        const result = await saveConversationFiles(raw, files, skipped)

        expect(files.size).toBe(0)
        expect(skipped[0].reason).toBe('HTTP 403')
        expect(result.mapping.m0.message!.metadata.attachments![0].export_path).toBeUndefined()
    })

    it('rewrites both parts and interactive fallback without duplicate downloads', async () => {
        const raw = conversation(['[report](sandbox:/mnt/data/report.docx)'])
        const fallback = '[Download](sandbox:/mnt/data/report.docx)'
        raw.mapping.m1.message!.metadata.model_dil_v2 = { fallbackMarkdown: fallback }
        const files = new Map<string, Blob>()

        const result = await saveConversationFiles(raw, files)

        expect(partOf(result, 'm1')).toBe('[report](files/file_report/report.docx)')
        expect(result.mapping.m1.message!.metadata.model_dil_v2!.fallbackMarkdown).toBe('[Download](files/file_report/report.docx)')
        expect(raw.mapping.m1.message!.metadata.model_dil_v2!.fallbackMarkdown).toBe(fallback)
        expect(partOf(raw, 'm1')).toBe('[report](sandbox:/mnt/data/report.docx)')
        const downloads = fetchMock.mock.calls.filter(([url]) => url.includes('/interpreter/download'))
        expect(downloads).toHaveLength(1)
    })

    it('discovers fallback-only files and retains missing links', async () => {
        const raw = conversation(['Widget markup'])
        raw.mapping.m1.message!.metadata.model_dil_v2 = {
            fallbackMarkdown: '[report](sandbox:/mnt/data/report.docx) [missing](sandbox:/mnt/data/gone.pdf)',
        }
        const files = new Map<string, Blob>()
        const skipped: SkippedFile[] = []

        const result = await saveConversationFiles(raw, files, skipped)

        expect(files.has('files/file_report/report.docx')).toBe(true)
        expect(result.mapping.m1.message!.metadata.model_dil_v2!.fallbackMarkdown)
            .toBe('[report](files/file_report/report.docx) [missing](sandbox:/mnt/data/gone.pdf)')
        expect(skipped).toEqual([
            { conversationId: 'chat', title: 'chat', fileName: 'gone.pdf', reason: 'ace_pod_expired' },
        ])
    })

    it('keeps fallback-only links scoped to the reply that generated the file', async () => {
        const raw = conversation(['Widget v1', 'Widget v2'])
        for (const id of ['m1', 'm3']) {
            raw.mapping[id].message!.metadata.model_dil_v2 = { fallbackMarkdown: '[report](sandbox:/mnt/data/report.docx)' }
        }
        const result = await saveConversationFiles(raw, new Map())

        expect(result.mapping.m1.message!.metadata.model_dil_v2!.fallbackMarkdown).toBe('[report](files/file_report/report.docx)')
        expect(result.mapping.m3.message!.metadata.model_dil_v2!.fallbackMarkdown).toBe('[report](files/file_report2/report.docx)')
    })

    it('downloads one path again when a later reply writes it again', async () => {
        const files = new Map<string, Blob>()
        const result = await saveConversationFiles(conversation([
            '[v1](sandbox:/mnt/data/report.docx)',
            '[v2](sandbox:/mnt/data/report.docx)',
        ]), files)

        expect(partOf(result, 'm1')).toBe('[v1](files/file_report/report.docx)')
        expect(partOf(result, 'm3')).toBe('[v2](files/file_report2/report.docx)')
        expect(await text(files.get('files/file_report2/report.docx'))).toBe('report v2')
    })

    it('decodes the path and encodes the new link', async () => {
        const files = new Map<string, Blob>()
        const result = await saveConversationFiles(conversation(['[r](sandbox:/mnt/data/my%20report%20(final).docx)']), files)

        expect(files.has('files/file_report/my report (final).docx')).toBe(true)
        expect(partOf(result, 'm1')).toBe('[r](files/file_report/my%20report%20%28final%29.docx)')
    })

    it('keeps the reference to a file that cannot be downloaded', async () => {
        const files = new Map<string, Blob>()
        const raw = conversation(['[gone](sandbox:/mnt/data/gone.pdf)'])
        raw.mapping.m0.message!.metadata.attachments![0].id = 'file_deleted'

        const skipped: SkippedFile[] = []

        const result = await saveConversationFiles(raw, files, skipped)

        expect(files.size).toBe(0)
        expect(partOf(result, 'm1')).toBe('[gone](sandbox:/mnt/data/gone.pdf)')
        expect(result.mapping.m0.message!.metadata.attachments![0].export_path).toBeUndefined()
        expect(skipped).toEqual(expect.arrayContaining([
            { conversationId: 'chat', title: 'chat', fileName: 'notes.pdf', reason: 'file_not_found' },
            { conversationId: 'chat', title: 'chat', fileName: 'gone.pdf', reason: 'ace_pod_expired' },
        ]))
        expect(skipped).toHaveLength(2)
    })
})

describe('exports with files', () => {
    beforeEach(() => {
        settings.filesEnabled = true
        downloadFile.mockClear()
    })

    async function exportZip(exportAll: typeof exportAllToMarkdown) {
        await exportAll('{title}', [conversation(['[the report](sandbox:/mnt/data/report.docx)'])])
        const [, , blob] = downloadFile.mock.calls[0]
        return JSZip.loadAsync(await blob.arrayBuffer())
    }

    it('puts the files in the Markdown zip and links them', async () => {
        const zip = await exportZip(exportAllToMarkdown)

        expect(await zip.file('files/file_upload/notes.pdf')?.async('string')).toBe('pdf bytes')
        expect(await zip.file('files/file_report/report.docx')?.async('string')).toBe('report v1')
        const markdown = await zip.file('chat.md')!.async('string')
        expect(markdown).toContain('- 📎 [notes.pdf](files/file_upload/notes.pdf)')
        expect(markdown).toContain('[the report](files/file_report/report.docx)')
    })

    it('keeps downloaded file links in the rendered interactive Markdown', async () => {
        const raw = conversation(['[report](sandbox:/mnt/data/report.docx)'])
        raw.mapping.m1.message!.metadata.model_dil_v2 = {
            fallbackMarkdown: '[Download](sandbox:/mnt/data/report.docx)',
        }

        await exportAllToMarkdown('{title}', [raw])
        const [, , blob] = downloadFile.mock.calls[0]
        const zip = await JSZip.loadAsync(await blob.arrayBuffer())
        const markdown = await zip.file('chat.md')!.async('string')

        expect(markdown).toContain('[Download](files/file_report/report.docx)')
        expect(markdown).not.toContain('sandbox:/mnt/data/report.docx')
        expect(await zip.file('files/file_report/report.docx')?.async('string')).toBe('report v1')
    })

    it('puts the files in the JSON zip', async () => {
        const zip = await exportZip(exportAllToJson)

        expect(await zip.file('files/file_upload/notes.pdf')?.async('string')).toBe('pdf bytes')
        const json = JSON.parse(await zip.file('chat.json')!.async('string'))
        expect(json.mapping.m0.message.metadata.attachments[0].export_path).toBe('files/file_upload/notes.pdf')
    })

    it('reports the files it could not save with the batch result', async () => {
        const result = await exportAllToJson('{title}', [conversation(['[gone](sandbox:/mnt/data/gone.pdf)'])])

        expect(result.succeeded).toHaveLength(1)
        expect(result.skippedFiles).toEqual([
            { conversationId: 'chat', title: 'chat', fileName: 'gone.pdf', reason: 'ace_pod_expired' },
        ])
    })

    it('downloads nothing when the setting is off', async () => {
        settings.filesEnabled = false
        fetchMock.mockClear()

        const zip = await exportZip(exportAllToMarkdown)

        expect(zip.file(/^files\//)).toHaveLength(0)
        expect(fetchMock).not.toHaveBeenCalled()
    })
})
