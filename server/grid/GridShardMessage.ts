export type GridShardMessage = GridShardMessage.PatchCreate | GridShardMessage.PatchStateCreate | GridShardMessage.GuestBook | GridShardMessage.MetaUpdate | GridShardMessage.ScriptUpdate

export namespace GridShardMessage {
  export type PatchCreate = {
    type: 'patchCreate'
    payload: {
      sender: string
      parcelId: number
      patch: {
        [x: string]: unknown
      }
    }
  }

  export type PatchStateCreate = {
    type: 'patchStateCreate'
    payload: {
      sender: string
      parcelId: number
      patch: {
        [x: string]: unknown
      }
    }
  }

  export type GuestBook = {
    type: 'guestbook'
    payload: { parcelId: number; uuid: string; sender: string }
  }

  export type MetaUpdate = {
    type: 'metaUpdate'
    payload: {
      parcelId: number
    }
  }

  export type ScriptUpdate = {
    type: 'scriptUpdate'
    payload: {
      parcelId: number
    }
  }
}
