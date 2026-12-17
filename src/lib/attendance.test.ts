import { beforeEach, describe, expect, it } from 'vitest'
import { _localAttendanceApi as A } from '@/api/attendance'
import { useStore } from '@/store'
import { localToIso, localDate } from '@/lib/attendance'

const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString()
const as = (id: string) => useStore.setState({ currentUserId: id })
const day = () => localDate(new Date().toISOString(), 'Asia/Jakarta')
// u1 = Admin, u2 = HR (both can manage), u4 = viewer (cannot).
beforeEach(() => { useStore.setState({ attendance: [] }); as('u4') })

describe('attendance in browser-only mode', () => {
  it('clocks in and out, and refuses the wrong order', async () => {
    await expect(A.clockOut('')).rejects.toThrow('not clocked in')
    const r = await A.clockIn('office')
    expect(r.status).toBe('open')
    await expect(A.clockIn('')).rejects.toThrow('already clocked in')
    await new Promise((res) => setTimeout(res, 5))
    expect((await A.clockOut('bye')).status).toBe('closed')
    await expect(A.clockOut('')).rejects.toThrow('not clocked in')
    expect((await A.me(day(), day())).records).toHaveLength(1)
  })

  it('turns a forgotten clock-out into "missed"', async () => {
    useStore.setState({ attendance: [{ id: 'x', userId: 'u4', userName: 'Dewi', clockIn: ago(20), clockOut: null, status: 'open', noteIn: '', noteOut: '', source: 'self', editedBy: null, editReason: '', workDate: localDate(ago(20), 'Asia/Jakarta') }] })
    await expect(A.clockOut('')).rejects.toThrow('missed clock-out')
    expect(useStore.getState().attendance[0]?.status).toBe('missed')
    expect((await A.clockIn('')).status).toBe('open')
  })

  it('rejects too-long notes', async () => {
    await expect(A.clockIn('x'.repeat(501))).rejects.toThrow('500')
  })

  it('only attendance.view sees the team; only attendance.manage corrects', async () => {
    await expect(A.today()).rejects.toThrow('permission')
    await expect(A.report(day(), day())).rejects.toThrow('permission')
    await expect(A.add({ userId: 'u3', clockIn: ago(30), clockOut: ago(22), reason: 'forgot' })).rejects.toThrow('permission')
    as('u2')
    expect((await A.today()).people.length).toBeGreaterThan(0)
  })

  it('HR corrections: reason, order, future, 24 h, overlap and own records', async () => {
    as('u2')
    const ok = { userId: 'u3', clockIn: ago(30), clockOut: ago(22), reason: 'Forgot to clock' }
    expect((await A.add(ok)).source).toBe('hr')
    await expect(A.add(ok)).rejects.toThrow('overlap')
    await expect(A.add({ ...ok, clockIn: ago(50), clockOut: ago(51) })).rejects.toThrow('after clock-in')
    await expect(A.add({ ...ok, clockIn: ago(1), clockOut: new Date(Date.now() + 3600_000).toISOString() })).rejects.toThrow('future')
    await expect(A.add({ ...ok, clockIn: ago(80), clockOut: ago(50) })).rejects.toThrow('24 hours')
    await expect(A.add({ ...ok, clockIn: ago(60), clockOut: ago(55), reason: 'x' })).rejects.toThrow('Say why')
    await expect(A.add({ ...ok, clockIn: ago(60), clockOut: ago(55), userId: 'u2' })).rejects.toThrow('your own')
    await expect(A.add({ ...ok, clockIn: ago(60), clockOut: ago(55), userId: 'nobody' })).rejects.toThrow('does not exist')
  })

  it('HR fixes a missed clock-out and deletes with a reason', async () => {
    useStore.setState({ attendance: [{ id: 'm', userId: 'u3', userName: 'Budi', clockIn: ago(40), clockOut: null, status: 'missed', noteIn: '', noteOut: '', source: 'self', editedBy: null, editReason: '', workDate: localDate(ago(40), 'Asia/Jakarta') }] })
    as('u2')
    await expect(A.correct('m', { reason: 'fix it' })).rejects.toThrow('clock-out time')
    expect((await A.correct('m', { clockOut: ago(32), reason: 'Left at 17:00' })).status).toBe('closed')
    await expect(A.remove('m', '')).rejects.toThrow('Say why')
    await A.remove('m', 'duplicate')
    expect(useStore.getState().attendance).toHaveLength(0)
  })

  it('converts local Jakarta time to UTC', () => {
    expect(localToIso('2026-12-18', '09:00', 'Asia/Jakarta')).toBe('2026-12-18T02:00:00.000Z')
  })
})
