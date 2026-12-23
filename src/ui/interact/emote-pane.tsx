import { Component } from 'preact'
import { Emotes } from '../../../common/messages/constant'
import Connector from '../../connector'
import { onGridArrowKeys } from '../../../web/src/helpers/keynav'

export class EmotePane extends Component<{ insert?: (emoji: string) => void }> {
  get connector(): Connector {
    return window.connector
  }

  get emojis() {
    // Emotes are from the @cryptovoxels/messages; see https://github.com/cryptovoxels/messages/pull/7
    return Emotes
  }

  componentDidMount() {
    if (this.props.insert) return
    ;(this.base as HTMLElement).querySelector<HTMLElement>('[tabindex]')?.focus({ preventScroll: true })
  }

  emote(emoji: string) {
    if (this.props.insert) return this.props.insert(emoji)
    this.connector.emote(emoji)
  }

  render() {
    return (
      <section class="emote" onKeyDown={onGridArrowKeys}>
        <h2>Emote</h2>

        <div class="EmoteList">
          <ul>
            {this.emojis.slice(0, 40).map((e) => (
              <li key={e} tabIndex={0} onClick={() => this.emote(e)}>
                {e}
              </li>
            ))}
          </ul>
        </div>
      </section>
    )
  }
}
