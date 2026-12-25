import { Login } from './auth/login'
import UploadButton from './components/upload-button'
import { app } from './state'

export default function AssetsNew({ path }: { path?: string }) {
  if (!app.signedIn) return <Login reason="upload an asset" />
  return (
    <section>
      <hgroup>
        <h1>Upload Asset</h1>
        <p>
          Drop .vox files here or <a href="/wearables/new">create a wearable</a>.
        </p>
      </hgroup>

      <article>
        <UploadButton />
      </article>
    </section>
  )
}
