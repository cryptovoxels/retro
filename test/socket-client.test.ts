import { afterEach, expect, it, vi } from 'vitest'
import { SocketClient } from '../src/utils/socket-client'

class TestGrid extends SocketClient {
  constructor() {
    super('grid', () => 'wss://grid.test')
  }
  onConnect() {}
  onOpen() {}
  onMessage() {}
  onClose() {
    return true
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

it('reuses the grid socket when login reconnects before world startup', () => {
  const socket = Object.assign(new EventTarget(), { readyState: WebSocket.CONNECTING, close: vi.fn() })
  const open = vi.fn(() => socket)
  vi.stubGlobal('WebSocket', open)
  const grid = new TestGrid()

  grid.reconnect()
  expect(open).toHaveBeenCalledTimes(1)
  grid.connect()

  expect(open).toHaveBeenCalledTimes(1)
  expect(socket.close).not.toHaveBeenCalled()
})
