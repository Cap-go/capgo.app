import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { install } from '../src/modules/native-notifications'

const mocks = vi.hoisted(() => ({
  getState: vi.fn(async () => ({ isActive: true })),
  register: vi.fn(async () => {}),
  unregister: vi.fn(async () => {}),
  proof: vi.fn(),
  spoofed: false,
  onAuth: vi.fn(),
  onState: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true } }))
vi.mock('@capacitor/app', () => ({
  App: { getInfo: async () => ({ id: 'test.app' }), getState: mocks.getState, addListener: mocks.onState },
}))
vi.mock('@capgo/capacitor-notifications', () => ({
  CapgoNotifications: {
    enableUpdaterIntegration: vi.fn(),
    configure: vi.fn(),
    addListener: vi.fn(),
    register: mocks.register,
    unregister: mocks.unregister,
  },
}))
vi.mock('~/services/capgoApi', () => ({ invokeCapgoApi: mocks.proof }))
vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://example.com',
  isSpoofed: () => mocks.spoofed,
  useConsole: () => ({ auth: { onAuthStateChange: mocks.onAuth } }),
}))

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  vi.resetAllMocks()
  mocks.spoofed = false
  await install({} as Parameters<typeof install>[0])
  await vi.dynamicImportSettled()
})

afterEach(() => {
  vi.useRealTimers()
})

async function auth(id: string | null) {
  mocks.proof.mockResolvedValue({ data: { externalId: id, identityProof: 'proof' } })
  mocks.onAuth.mock.calls[0][0](id ? 'SIGNED_IN' : 'SIGNED_OUT', id ? { user: { id } } : null)
  await vi.runAllTimersAsync()
}

async function resume() {
  const change = mocks.onState.mock.calls[0][1]
  change({ isActive: false })
  change({ isActive: true })
  await vi.runAllTimersAsync()
}

it('checks activity only once across sign-in and 20 foreground cycles', async () => {
  await auth('alice')
  for (let i = 0; i < 20; i++)
    await resume()
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(mocks.proof).toHaveBeenCalledTimes(1)
  expect(mocks.getState).toHaveBeenCalledTimes(1)
})

it('defers background launches and failed activity checks until an active retry', async () => {
  mocks.getState.mockResolvedValueOnce({ isActive: false }).mockRejectedValueOnce(new Error('bridge unavailable'))
  await auth('alice')
  await resume()
  expect(mocks.proof).not.toHaveBeenCalled()
  await resume()
  expect(mocks.getState).toHaveBeenCalledTimes(3)
  expect(mocks.register).toHaveBeenCalledTimes(1)
})

it('rechecks activity after a dropped proof request and failed native registration', async () => {
  mocks.proof.mockRejectedValueOnce(new Error('offline'))
  mocks.register.mockRejectedValueOnce(new Error('registration failed'))
  await auth('alice')
  expect(mocks.register).not.toHaveBeenCalled()
  await resume()
  await resume()
  await resume()
  expect(mocks.getState).toHaveBeenCalledTimes(3)
  expect(mocks.proof).toHaveBeenCalledTimes(3)
  expect(mocks.register).toHaveBeenCalledTimes(2)
})

it('clears registration on logout and checks again for the same user', async () => {
  await auth('alice')
  await auth(null)
  await resume()
  expect(mocks.unregister).toHaveBeenCalledTimes(1)
  expect(mocks.getState).toHaveBeenCalledTimes(1)
  await auth('alice')
  expect(mocks.getState).toHaveBeenCalledTimes(2)
  expect(mocks.register).toHaveBeenCalledTimes(2)
})

it.each(['logout', 'switch', 'spoof', 'relogin'])('discards an active result after %s during the bridge call', async (change) => {
  let release!: () => void
  mocks.getState.mockImplementationOnce(() => new Promise((resolve) => {
    release = () => resolve({ isActive: true })
  }))
  await auth('alice')
  if (change === 'spoof')
    mocks.spoofed = true
  else if (change === 'logout')
    await auth(null)
  else {
    mocks.getState.mockResolvedValueOnce({ isActive: false })
    if (change === 'relogin')
      await auth(null)
    await auth(change === 'switch' ? 'bob' : 'alice')
  }
  release()
  await vi.runAllTimersAsync()
  expect(mocks.proof).not.toHaveBeenCalled()
  if (change === 'switch') {
    await resume()
    expect(mocks.register).toHaveBeenCalledWith(expect.objectContaining({ externalId: 'bob' }))
  }
})

it('keeps a successful activity check across a same-user token refresh when the next check fails', async () => {
  let release!: () => void
  mocks.getState.mockImplementationOnce(() => new Promise((resolve) => {
    release = () => resolve({ isActive: true })
  })).mockRejectedValueOnce(new Error('bridge unavailable'))
  await auth('alice')
  mocks.onAuth.mock.calls[0][0]('TOKEN_REFRESHED', { user: { id: 'alice' } })
  await vi.runAllTimersAsync()
  expect(mocks.register).not.toHaveBeenCalled()
  release()
  await vi.runAllTimersAsync()
  expect(mocks.register).toHaveBeenCalledTimes(1)
  expect(mocks.register).toHaveBeenCalledWith(expect.objectContaining({ externalId: 'alice' }))
})
