import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { toggleGuestBookUi } from '../src/ui/guest-book-ui'
import cachedFetch, { invalidateUrl } from '../web/src/helpers/cached-fetch'
import { giftWearable } from '../web/src/helpers/gift-wearable'

const owner = '0x' + '11'.repeat(20)
const guest = '0x' + '22'.repeat(20)
const hat = { id: 'hat', name: 'Hat', is_owned: true, quantity: 2, chain_id: 137, collection_address: '0x' + 'ab'.repeat(20), token_id: 0 }
const { send, wait, balance } = vi.hoisted(() => ({ send: vi.fn(), wait: vi.fn(), balance: vi.fn() }))
vi.mock('../common/helpers/apis', () => ({ getAvatarNameFromWallet: async () => null }))
vi.mock('../web/src/state', () => ({
  app: {
    get wallet() {
      return owner
    },
    get state() {
      return { wallet: owner }
    },
    signedIn: true,
    on: vi.fn(),
    removeListener: vi.fn(),
    showSnackbar: vi.fn(),
  },
  AppEvent: { Change: 'change' },
}))
vi.mock('../web/src/helpers/cached-fetch', () => ({ default: vi.fn(), invalidateUrl: vi.fn() }))
vi.mock('../web/src/auth/login-helper', () => ({ changeNetwork: async () => ({ success: true }) }))
vi.mock('ethers', async (original) => ({
  ...(await original<any>()),
  ethers: {
    BrowserProvider: class {
      getNetwork = async () => ({ chainId: 137 })
      getSigner = async () => ({ address: owner })
    },
    Contract: class {
      balanceOf = balance
      safeTransferFrom = send
    },
  },
}))

const book = { parcel: { canEdit: true }, description: {}, getVerifiedWallets: () => [owner, guest], verifySignature: vi.fn(), signatures: { [guest]: 'signature' } } as any
const buttons = () => document.querySelectorAll<HTMLInputElement>('tbody input[value="Gift"]')

afterEach(() => {
  if (document.querySelector('dialog')) toggleGuestBookUi(book)
  vi.unstubAllGlobals()
  vi.clearAllMocks()
})

it('keeps gifting out of visitor dialogs and loads no inventory', () => {
  toggleGuestBookUi({ ...book, parcel: { canEdit: false } })
  expect(document.querySelector('details')).toBeNull()
  expect(buttons()).toHaveLength(0)
  expect(cachedFetch).not.toHaveBeenCalled()
})

it('updates the open table after a saved signature or reset', () => {
  const live = { ...book, canReset: true }
  toggleGuestBookUi(live)
  expect(document.querySelector('details')).toBeTruthy()
  live.getVerifiedWallets = () => [owner, guest, '0x' + '33'.repeat(20)]
  act(() => live.onSignatures())
  expect(document.querySelectorAll('tbody tr')).toHaveLength(3)
  live.getVerifiedWallets = () => []
  act(() => live.onSignatures())
  expect(document.querySelector('table')).toBeNull()
  toggleGuestBookUi(live)
  expect(live.onSignatures).toBeUndefined()
})

it('gifts one held Polygon wearable to a current signer and waits for confirmation', async () => {
  vi.stubGlobal('ethereum', {})
  vi.stubGlobal(
    'confirm',
    vi.fn(() => true),
  )
  const assets = [hat, { ...hat, is_owned: false }, { ...hat, quantity: 0 }, { ...hat, chain_id: 0 }, { ...hat, token_id: null }]
  vi.mocked(cachedFetch).mockResolvedValue({ json: async () => ({ assets }) } as any)
  toggleGuestBookUi(book)
  expect(document.querySelectorAll('tbody tr')).toHaveLength(2)
  expect(cachedFetch).not.toHaveBeenCalled()
  expect(document.querySelector('select')).toBeNull()
  expect(buttons()).toHaveLength(1)
  buttons()[0].click()
  await vi.waitFor(() => expect(document.querySelector('select')).toBeTruthy())
  const picker = document.querySelector('select')!
  expect(picker.options).toHaveLength(2)
  picker.value = hat.id
  act(() => {
    picker.dispatchEvent(new Event('change'))
  })
  const button = document.querySelector<HTMLInputElement>('input[value="Send one"]')!
  button.click()
  expect(confirm).not.toHaveBeenCalled()
  book.verifySignature.mockReturnValue(true)
  balance.mockResolvedValue(2)
  send.mockResolvedValue({ wait })
  let finish!: () => void
  wait.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)))
  button.click()
  await vi.waitFor(() => expect(wait).toHaveBeenCalled())
  expect(send).toHaveBeenCalledWith(owner, guest, 0, 1, '0x')
  expect(button.value).toBe('Sending...')
  expect(button.disabled).toBe(true)
  finish()
  await vi.waitFor(() => expect(document.querySelector('tbody')!.textContent).toContain('Sent'))
  expect(document.querySelector('select')).toBeNull()
  expect(buttons()).toHaveLength(0)
  expect(send).toHaveBeenCalledTimes(1)
  expect(invalidateUrl).toHaveBeenCalledTimes(2)
})

it('checks the live balance before sending', async () => {
  vi.stubGlobal('ethereum', {})
  balance.mockResolvedValue(0)
  await expect(giftWearable(hat, guest)).rejects.toThrow('no copies')
  expect(send).not.toHaveBeenCalled()
})
