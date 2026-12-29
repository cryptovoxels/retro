import { LookLinks } from '../../looks'
import * as ethers from 'ethers'
import { useEffect, useState } from 'preact/hooks'
import { format } from 'timeago.js'
import { copyTextToClipboard } from '../../../../common/helpers/utils'
import { ApiAvatar } from '../../../../common/messages/api-avatars'
import { SimpleSpaceRecord } from '../../../../common/messages/space'
import { Costume } from '../../../../common/types'
import { ethTrunc } from '../../../../common/utils'
import { Contributor } from '../../../account/contributor'
import { Parcels } from '../../../account/parcels'
import { Spaces } from '../../../account/spaces'
import cachedFetch from '../../helpers/cached-fetch'
import { app } from '../../state'
import { PanelType } from '../panel'
import WompsList from '../../womps-list'
import { truncate } from 'lodash'
import Delegations from '../account/delegations'

type Props = {
  walletOrUUId: string
  tab?: string
  isOwner?: boolean
}

export default function Profile(props: Props) {
  const [avatar, setAvatar] = useState<ApiAvatar | undefined>(undefined)
  const [costumes, setCostumes] = useState<Costume[]>([])
  const [collections, setCollections] = useState<{ id: number; name: string }[]>([])
  const [spaces, setSpaces] = useState<SimpleSpaceRecord[]>([])
  const [ChatHistory, setChatHistory] = useState<typeof import('../../../../src/ui/interact/chat').ChatHistory>()
  const { walletOrUUId, isOwner } = props

  useEffect(() => {
    import('../../../../src/ui/interact/chat').then((m) => setChatHistory(() => m.ChatHistory)).catch(console.error)
  }, [])

  useEffect(() => {
    cachedFetch(`/api/avatars/${walletOrUUId}.json`)
      .then((r) => r.json())
      .then((data) => setAvatar(data.avatar))
    cachedFetch(`/api/avatars/${walletOrUUId}/costumes`)
      .then((r) => r.json())
      .then((data) => setCostumes(data.costumes ?? []))
    cachedFetch(`/api/collections?owner=${walletOrUUId}&limit=50`)
      .then((r) => r.json())
      .then((data) => setCollections(data.collections ?? []))
    cachedFetch(`/api/wallet/${walletOrUUId}/spaces.json`)
      .then((r) => r.json())
      .then((data) => setSpaces(data.spaces ?? []))
  }, [walletOrUUId])

  const walletAddress = (() => {
    try {
      return ethers.getAddress(walletOrUUId)
    } catch {
      return undefined
    }
  })()

  const copyWallet = () =>
    copyTextToClipboard(
      walletOrUUId,
      () => app.showSnackbar(`Copied wallet address`, PanelType.Success),
      () => app.showSnackbar(`Could not copy`, PanelType.Info),
    )

  const name = avatar?.name
  const hasWallet = !!walletAddress

  return (
    <section class="columns profile">
      <article>
        {name && (
          <hgroup>
            <h1>{name}</h1>
            {isOwner && (
              <a href="/account/edit" role="button">
                edit account
              </a>
            )}
          </hgroup>
        )}
        {avatar?.costume_id && <LookLinks query={'worn=' + avatar.costume_id} title="Shop this look" />}
        {avatar?.description && <p>{avatar.description}</p>}

        <dl class="profile-properties">
          {hasWallet && (
            <>
              <dt>wallet</dt>
              <dd>
                <button type="button" onClick={copyWallet} title="Copy wallet address">
                  {ethTrunc(walletOrUUId)}
                </button>{' '}
                <a href={`https://etherscan.io/address/${walletOrUUId}`} target="_blank" rel="noopener noreferrer">
                  etherscan
                </a>
              </dd>
            </>
          )}

          {avatar?.social_link_1 && (
            <>
              <dt>homepages</dt>
              <dd>
                <a href={avatar.social_link_1} target="_blank" rel="noopener noreferrer">
                  {truncate(avatar.social_link_1, { length: 48 })}
                </a>
                {avatar.social_link_2 && (
                  <div>
                    <a href={avatar.social_link_2} target="_blank" rel="noopener noreferrer">
                      {truncate(avatar.social_link_2, { length: 48 })}
                    </a>
                  </div>
                )}
              </dd>
            </>
          )}

          {avatar?.moderator && (
            <>
              <dt>role</dt>
              <dd>moderator</dd>
            </>
          )}

          <dt>joined</dt>
          <dd>{avatar?.created_at ? format(avatar.created_at) : 'the mists of time'}</dd>
        </dl>

        {isOwner && <Delegations />}
        {isOwner && (
          <p>
            <a href="/pair">Pair or disconnect a device</a>
          </p>
        )}

        <details class="inspector-section" open>
          <summary>recent chats</summary>
          {ChatHistory && <ChatHistory key={walletOrUUId} author={walletOrUUId} />}
          <a href="/chat">chat history</a>
        </details>

        <Parcels wallet={walletOrUUId} isOwner={isOwner} />
        <Contributor wallet={walletOrUUId} isOwner={isOwner} />
        <Spaces wallet={walletOrUUId} isOwner={isOwner} />

        {collections.length > 0 && (
          <details class="inspector-section" open>
            <summary>
              collections <small>{collections.length}</small>
            </summary>
            <table>
              <tbody>
                {collections.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <a href={`/collections/${c.id}`}>{c.name}</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}

        {costumes.length > 0 && (
          <details class="inspector-section" open>
            <summary>
              costumes <small>{costumes.length}</small>
            </summary>
            <table>
              <tbody>
                {costumes.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <a href={`/costumer/${c.id}`}>{c.name}</a>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        )}

        <details class="inspector-section" open>
          <summary>womps</summary>
          <WompsList numberToShow={16} collapsed={false} ttl={60} fetch={`/womps/by/${walletOrUUId}`} quiet />
          <a href="/womps">more</a>
        </details>
      </article>
    </section>
  )
}
