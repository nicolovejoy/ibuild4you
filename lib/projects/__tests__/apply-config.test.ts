import { describe, it, expect, vi, beforeEach } from 'vitest'
import { applyProjectConfig } from '../apply-config'

// =============================================================================
// applyProjectConfig called directly, with no route in front of it. The route's
// behaviour is covered under app/api/projects/__tests__/; these tests pin the
// library function's contract, which the round approval relies on: a result
// ({ ok, status, body }) instead of a Response.
// =============================================================================

const mockApplyImport = vi.fn()
vi.mock('@/lib/sessions/apply-import', () => ({
  applyImportToOpenSession: (...args: unknown[]) => mockApplyImport(...args),
}))

const mockUpdate = vi.fn<(data: Record<string, unknown>) => Promise<void>>(async () => {})
const mockDocGet = vi.fn()
const db = {
  collection: () => ({
    doc: () => ({ get: mockDocGet, update: mockUpdate }),
    // The slug lookup: no collisions.
    where: () => ({ limit: () => ({ get: async () => ({ empty: true, docs: [] }) }) }),
  }),
} as unknown as FirebaseFirestore.Firestore

describe('applyProjectConfig', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockDocGet.mockResolvedValue({ exists: true, data: () => ({ title: 'Old Title', language: 'en' }) })
    mockApplyImport.mockResolvedValue({ result: 'applied', welcomePosted: true })
  })

  it('404 when the project does not exist, and nothing is written', async () => {
    mockDocGet.mockResolvedValue({ exists: false, data: () => undefined })
    const result = await applyProjectConfig(db, 'proj-1', { context: 'x' })
    expect(result).toEqual({ ok: false, status: 404, body: { error: 'Project not found' } })
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('ignores fields that are not on the allowed list', async () => {
    const result = await applyProjectConfig(db, 'proj-1', { context: 'Be kind', owner_id: 'evil', slug: 'hijack' })
    expect(result.ok).toBe(true)
    const written = mockUpdate.mock.calls[0][0]
    expect(written.context).toBe('Be kind')
    expect(written).not.toHaveProperty('owner_id')
    expect(written).not.toHaveProperty('slug')
    if (result.ok) expect(result.body).toMatchObject({ id: 'proj-1', context: 'Be kind' })
  })

  it('400 for a language that is not en or fr, and nothing is written', async () => {
    const result = await applyProjectConfig(db, 'proj-1', { language: 'de' })
    expect(result).toEqual({ ok: false, status: 400, body: { error: 'language must be one of: en, fr' } })
    expect(mockUpdate).not.toHaveBeenCalled()
  })

  it('400 for a model that is not allowed; a blank model clears the choice', async () => {
    const bad = await applyProjectConfig(db, 'proj-1', { model: 'gpt-4' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.status).toBe(400)
    const cleared = await applyProjectConfig(db, 'proj-1', { model: '' })
    expect(cleared.ok).toBe(true)
    expect(mockUpdate.mock.calls[0][0].model).toBeNull()
  })

  it('round_autodraft is not a config field', async () => {
    const result = await applyProjectConfig(db, 'proj-1', { round_autodraft: true, title: 'T' })
    expect(result.ok).toBe(true)
    const written = mockUpdate.mock.calls[0][0]
    expect(written.title).toBe('T')
    expect(written).not.toHaveProperty('round_autodraft')
  })

  it('a title change regenerates the slug', async () => {
    const result = await applyProjectConfig(db, 'proj-1', { title: "Sam's Cafe App" })
    expect(result.ok).toBe(true)
    expect(mockUpdate.mock.calls[0][0].slug).toBe('sams-cafe-app')
  })

  it('payload_pasted_at runs the import on the open conversation and says what it did', async () => {
    const result = await applyProjectConfig(db, 'proj-1', { payload_pasted_at: '2026-12-03T10:00:00.000Z' })
    expect(mockApplyImport).toHaveBeenCalledTimes(1)
    expect(mockApplyImport.mock.calls[0][1]).toBe('proj-1')
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.body).toMatchObject({ import_applied: 'applied', import_welcome_posted: true })
  })

  it('an import that throws leaves the update done and answers import_applied null', async () => {
    mockApplyImport.mockRejectedValue(new Error('boom'))
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const result = await applyProjectConfig(db, 'proj-1', { payload_pasted_at: '2026-12-03T10:00:00.000Z' })
    expect(mockUpdate).toHaveBeenCalledTimes(1)
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.body).toMatchObject({ import_applied: null, import_welcome_posted: false })
    expect(errSpy).toHaveBeenCalledWith('[projects] apply_import_failed', expect.any(Error))
    errSpy.mockRestore()
  })

  it('no import runs when payload_pasted_at is not sent', async () => {
    const result = await applyProjectConfig(db, 'proj-1', { context: 'x' })
    expect(mockApplyImport).not.toHaveBeenCalled()
    if (result.ok) expect(result.body).not.toHaveProperty('import_applied')
  })

  it('uses the project data the caller passes instead of reading it again', async () => {
    const result = await applyProjectConfig(db, 'proj-1', { context: 'x' }, { title: 'Known' })
    expect(result.ok).toBe(true)
    expect(mockDocGet).not.toHaveBeenCalled()
  })
})
