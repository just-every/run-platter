import { date, escape, field, form, panel } from './shared'

const back = '/app/settings'
/** One pasted text connects the tool that keeps the deals. Only the owner sees it. */
export function salesConnectionPanel(s: any) {
 const c = s.salesConnection
 if (!c) return ''
 const refused = c.problem === 'refused'
 const connect = form('sales.connect', back, '<p>In Orbit, open Settings › Capture › Website and app events, choose “Calls, offers and payments from another tool”, and copy the connection. Platter then tells it when an offer is sent, opened, changed, signed, declined, withdrawn or expired and when a payment is recorded or returned, with the client’s name and email address, the offer’s title and its amount. A client’s private link is never shared.</p>'
  + field('Connection', 'connection', '', 'type="password" autocomplete="off" required placeholder="https://…#…"')
  + (c.connected ? '' : '<label><input type="checkbox" name="recent" value="yes">Also tell it about the last 30 days</label>') + '<button>Connect</button>')
 if (!c.connected) return panel('The tool that keeps your deals', '<p>Connect Orbit once, and each offer, signature and payment shows on its deal by itself.</p><details><summary>Connect</summary>' + connect + '</details>')
 return panel('The tool that keeps your deals', `<p>Connected to <strong>${escape(c.host)}</strong> since ${date(c.connectedAt)}. ${c.lastToldAt ? `Last told ${date(c.lastToldAt)}.` : 'Nothing to tell yet.'}</p>`
  + (c.problem === 'unreachable' ? `<p role="alert">It has not answered since ${date(c.problemSince)}. Platter tries again every 15 minutes and then tells everything it missed, in order.</p>` : '')
  + (refused ? `<p role="alert">It has refused this connection since ${date(c.problemSince)}. It was removed or switched off there. Copy a new connection there and paste it below, or disconnect. Nothing is lost meanwhile.</p>` : '')
  + (c.refusedEvents ? `<p>${escape(c.refusedEvents)} ${c.refusedEvents === 1 ? 'change was' : 'changes were'} not accepted there. Compare your recent offers with your deals.</p>` : '')
  + (refused ? '<details open><summary>Connect again</summary>' + connect + '</details>' : '')
  + form('sales.disconnect', back, '<p>Platter then stops telling it about offers. What it already knows stays there.</p><button class="secondary">Disconnect</button>'))
}
