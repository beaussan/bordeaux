import { describe, expect, it } from 'vitest'
import { api, tokenFor } from './helpers.ts'

type Who = { actor: string; principal: string; profile: string | null } | null
type TaskOf = { task: { for: string | null; assignedBy: Who; needs: string[]; needsBy: Who } }

describe('a task', () => {
  it('says who set who it is for, for anyone included, and who set what it waits for, whoever did last', async () => {
    const owner = await tokenFor(240, 'ines')
    const asTriage = { 'x-board-profile': 'triage' }
    const me = { actor: 'bordeaux:user:240', principal: 'bordeaux:user:240', profile: null }
    const triage = { actor: 'bordeaux:user:240+triage', principal: 'bordeaux:user:240', profile: 'triage' }

    // For anyone, waiting for nothing: its maker made it for anyone, and no one had it wait.
    const first = (await api(owner, 'POST', '/tasks', { channel: 'task-authors', text: 'the first step' })).body.task as TaskOf & { id: string }
    expect([first.task.assignedBy, first.task.needsBy]).toEqual([me, null])

    // A profile makes one for a helper, waiting on the first: it did both.
    const made = (await api(owner, 'POST', '/tasks', { channel: 'task-authors', text: 'the second step', for: 'bordeaux:user:240+helper', needs: [first.id] }, asTriage)).body.task as TaskOf & { id: string }
    expect([made.task.assignedBy, made.task.needsBy]).toEqual([triage, triage])

    // Its principal replaces what it waits for: the needs are its word now, who it's for still the profile's.
    const other = (await api(owner, 'POST', '/tasks', { channel: 'task-authors', text: 'a step beside it' })).body.task as { id: string }
    const needed = (await api(owner, 'POST', `/tasks/${made.id}/needs`, { needs: [first.id, other.id] })).body.task as TaskOf
    expect([needed.task.assignedBy, needed.task.needsBy]).toEqual([triage, me])

    // A reply leaves who did, as read back from the board.
    await api(owner, 'POST', '/messages', { re: made.id, text: 'on it soon' })
    const read = (await api(owner, 'GET', `/messages/${made.id}`)).body.message as TaskOf
    expect([read.task.assignedBy, read.task.needsBy]).toEqual([triage, me])

    // Back in the pool it says who put it back, as read from the board too; waiting for nothing, no one had it wait.
    expect(((await api(owner, 'POST', `/tasks/${made.id}/assign`, { for: null })).body.task as TaskOf).task.assignedBy).toEqual(me)
    const pooled = (await api(owner, 'GET', `/messages/${made.id}`, undefined, asTriage)).body.message as TaskOf
    expect([pooled.task.for, pooled.task.assignedBy]).toEqual([null, me])
    expect(((await api(owner, 'POST', `/tasks/${made.id}/needs`, { needs: [] })).body.task as TaskOf).task.needsBy).toBeNull()
    // Assigned again, whoever did that did.
    expect(((await api(owner, 'POST', `/tasks/${made.id}/assign`, { for: 'bordeaux:user:240+helper' }, asTriage)).body.task as TaskOf).task.assignedBy).toEqual(triage)
  })
})
