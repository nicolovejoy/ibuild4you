import { describe, it, expect } from 'vitest'
import {
  selectProjectView,
  isBuilderSideRole,
  hasOwnerRights,
  countsAsMakerActivity,
  resolveBuilderTab,
} from '@/lib/projects/project-view'

// =============================================================================
// PROJECT VIEW SELECTION (#110)
//
// Pins the role → view dispatch for /projects/[id]. Builder-side roles
// (owner, builder, admin) get the read-only BuilderProjectView by default and
// can explicitly join the maker chat via ?view=chat; maker-side roles
// (maker, apprentice) always get the chat. These tests exist because the
// dispatch previously lived untested in page.tsx and locked admins out of
// every conversation.
// =============================================================================

describe('selectProjectView', () => {
  it('gives maker-side roles the maker view regardless of the view param', () => {
    expect(selectProjectView('maker', null)).toBe('maker')
    expect(selectProjectView('maker', 'chat')).toBe('maker')
    expect(selectProjectView('apprentice', null)).toBe('maker')
    expect(selectProjectView('apprentice', 'chat')).toBe('maker')
  })

  it('gives builder-side roles the builder view by default', () => {
    expect(selectProjectView('owner', null)).toBe('builder')
    expect(selectProjectView('builder', null)).toBe('builder')
    expect(selectProjectView('admin', null)).toBe('builder')
  })

  it('lets builder-side roles join the chat via ?view=chat', () => {
    expect(selectProjectView('owner', 'chat')).toBe('maker')
    expect(selectProjectView('builder', 'chat')).toBe('maker')
    expect(selectProjectView('admin', 'chat')).toBe('maker')
  })

  it('ignores unknown view params', () => {
    expect(selectProjectView('owner', 'banana')).toBe('builder')
    expect(selectProjectView('builder', '')).toBe('builder')
  })
})

describe('isBuilderSideRole', () => {
  it('is true for owner, builder, and admin', () => {
    expect(isBuilderSideRole('owner')).toBe(true)
    expect(isBuilderSideRole('builder')).toBe(true)
    expect(isBuilderSideRole('admin')).toBe(true)
  })

  it('is false for maker, apprentice, and null', () => {
    expect(isBuilderSideRole('maker')).toBe(false)
    expect(isBuilderSideRole('apprentice')).toBe(false)
    expect(isBuilderSideRole(null)).toBe(false)
  })
})

describe('countsAsMakerActivity', () => {
  it('counts maker and apprentice messages', () => {
    expect(countsAsMakerActivity('maker')).toBe(true)
    expect(countsAsMakerActivity('apprentice')).toBe(true)
  })

  it('excludes builder-side senders and null', () => {
    // getProjectRole resolves system admins to 'owner', so 'owner' also
    // covers the admin case server-side.
    expect(countsAsMakerActivity('builder')).toBe(false)
    expect(countsAsMakerActivity('owner')).toBe(false)
    expect(countsAsMakerActivity(null)).toBe(false)
  })
})

// =============================================================================
// BUILDER TAB RESOLUTION
//
// Opening a brief lands on the Brief tab. A ?session= link with no ?tab=
// (the conversation picker writes those, and old bookmarks carry them) still
// means "show me that conversation", so it resolves to Conversations.
// =============================================================================

describe('resolveBuilderTab', () => {
  it('defaults to the brief tab', () => {
    expect(resolveBuilderTab(null, null)).toBe('brief')
    expect(resolveBuilderTab('', null)).toBe('brief')
  })

  it('honours an explicit tab', () => {
    expect(resolveBuilderTab('conversations', null)).toBe('conversations')
    expect(resolveBuilderTab('settings', null)).toBe('settings')
    expect(resolveBuilderTab('brief', 'abc')).toBe('brief')
  })

  it('maps legacy tab names', () => {
    expect(resolveBuilderTab('sessions', null)).toBe('conversations')
    expect(resolveBuilderTab('files', null)).toBe('brief')
  })

  it('sends the old People and Agent setup tabs to Settings', () => {
    expect(resolveBuilderTab('people', null)).toBe('settings')
    expect(resolveBuilderTab('setup', null)).toBe('settings')
  })

  it('opens conversations when a session is selected and no tab is given', () => {
    expect(resolveBuilderTab(null, 'abc')).toBe('conversations')
  })

  it('falls back to the default for an unknown tab', () => {
    expect(resolveBuilderTab('nonsense', null)).toBe('brief')
    expect(resolveBuilderTab('nonsense', 'abc')).toBe('conversations')
  })
})

// The resolve endpoint marks a system admin 'admin', and the server treats an
// admin as an owner of every brief (getProjectRole). The Brief tab hid "Draft
// the round now" from the admin because it compared with 'owner' alone.
describe('hasOwnerRights', () => {
  it('is true for an owner and for a system admin', () => {
    expect(hasOwnerRights('owner')).toBe(true)
    expect(hasOwnerRights('admin')).toBe(true)
  })

  it('is false for every other role and for none', () => {
    expect(hasOwnerRights('builder')).toBe(false)
    expect(hasOwnerRights('apprentice')).toBe(false)
    expect(hasOwnerRights('maker')).toBe(false)
    expect(hasOwnerRights(null)).toBe(false)
    expect(hasOwnerRights(undefined)).toBe(false)
  })
})
