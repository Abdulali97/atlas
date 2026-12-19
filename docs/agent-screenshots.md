# The agent’s own screenshots

During the session the agent wrote a browser test, [`tests/e2e/run-all.mjs`](../tests/e2e/run-all.mjs), that signs in, takes one incident from report to closure and then opens every screen. These are the 23 screenshots its run saved, copied unchanged from the session’s workspace: dark theme, 1440 × 900, with the demo data as it stood then. Select an image to open it at full size.

They show what the agent had in front of it when it decided the work was done, including two of the [known issues](../README.md#known-issues). For fresh captures in both themes, see the [screen tour](tour.md).

[Signing in](#signing-in) · [Reporting an incident](#reporting-an-incident) · [Dispatching a work order](#dispatching-a-work-order) · [Completing the work](#completing-the-work) · [Every screen](#every-screen) · [Back to the README](../README.md)

## Signing in

<table>
  <tr>
    <td width="50%"><a href="agent-screenshots/01-login.png"><img src="agent-screenshots/01-login.png" alt="The sign-in page with the demo accounts and their shared password printed under the form"></a></td>
    <td width="50%"><a href="agent-screenshots/02-overview-dark.png"><img src="agent-screenshots/02-overview-dark.png" alt="The overview in the dark theme, with empty tracks beside the work order backlog and asset availability counts"></a></td>
  </tr>
  <tr>
    <td><sub><b>01</b> · The sign-in page, with the demo accounts and their shared password printed under the form.</sub></td>
    <td><sub><b>02</b> · The overview after signing in. The backlog and availability bars are already empty tracks here.</sub></td>
  </tr>
  <tr>
    <td><a href="agent-screenshots/03-overview-light.png"><img src="agent-screenshots/03-overview-light.png" alt="The same overview in the light theme"></a></td>
    <td></td>
  </tr>
  <tr>
    <td><sub><b>03</b> · The same overview after the switch to the light theme, the only light screenshot in the run.</sub></td>
    <td></td>
  </tr>
</table>

## Reporting an incident

<table>
  <tr>
    <td width="50%"><a href="agent-screenshots/04-new-incident-modal.png"><img src="agent-screenshots/04-new-incident-modal.png" alt="The report incident dialog with the title E2E coolant pump failure and severity 2, high"></a></td>
    <td width="50%"><a href="agent-screenshots/05-incidents-list.png"><img src="agent-screenshots/05-incidents-list.png" alt="The incident list with the new incident at the top"></a></td>
  </tr>
  <tr>
    <td><sub><b>04</b> · Reporting “E2E coolant pump failure” at severity 2.</sub></td>
    <td><sub><b>05</b> · The new incident, INC-0017, at the top of the incident list.</sub></td>
  </tr>
  <tr>
    <td><a href="agent-screenshots/06-incident-detail.png"><img src="agent-screenshots/06-incident-detail.png" alt="The incident detail page, whose first timeline entry shows a raw JSON payload"></a></td>
    <td><a href="agent-screenshots/07-incident-mitigated.png"><img src="agent-screenshots/07-incident-mitigated.png" alt="The incident after it was acknowledged, investigated and mitigated, with both deadlines marked as paused"></a></td>
  </tr>
  <tr>
    <td><sub><b>06</b> · Its detail page. The first timeline entry prints its raw JSON payload.</sub></td>
    <td><sub><b>07</b> · Acknowledged, investigated and mitigated. The resolution deadline pauses while the incident is mitigated.</sub></td>
  </tr>
</table>

## Dispatching a work order

<table>
  <tr>
    <td width="50%"><a href="agent-screenshots/08-workorder-detail.png"><img src="agent-screenshots/08-workorder-detail.png" alt="Work order WO-0027, Replace coolant pump seal, created from the incident"></a></td>
    <td width="50%"><a href="agent-screenshots/09-recommendations.png"><img src="agent-screenshots/09-recommendations.png" alt="Eva Engineer and Omar Engineer ranked by score, with the reason behind each point"></a></td>
  </tr>
  <tr>
    <td><sub><b>08</b> · Work order WO-0027, created from the incident to replace the coolant pump seal.</sub></td>
    <td><sub><b>09</b> · Engineer suggestions: two engineers ranked by score, with the reason behind each point.</sub></td>
  </tr>
  <tr>
    <td><a href="agent-screenshots/10-reserve-modal.png"><img src="agent-screenshots/10-reserve-modal.png" alt="The reserve parts dialog with the main warehouse, a fuel filter and a quantity of two"></a></td>
    <td><a href="agent-screenshots/11-wo-reserved.png"><img src="agent-screenshots/11-wo-reserved.png" alt="The work order assigned to Eva Engineer, with two fuel filters reserved and marked active"></a></td>
  </tr>
  <tr>
    <td><sub><b>10</b> · Reserving two fuel filters from the main warehouse.</sub></td>
    <td><sub><b>11</b> · Eva Engineer assigned, and the reservation listed as active.</sub></td>
  </tr>
</table>

## Completing the work

<table>
  <tr>
    <td width="50%"><a href="agent-screenshots/12-wo-completed-engineer.png"><img src="agent-screenshots/12-wo-completed-engineer.png" alt="The engineer’s view of the completed work order, with completion notes, a ticked checklist and the fuel filters consumed"></a></td>
    <td width="50%"><a href="agent-screenshots/13-wo-approved.png"><img src="agent-screenshots/13-wo-approved.png" alt="The administrator’s view of the same work order, now approved"></a></td>
  </tr>
  <tr>
    <td><sub><b>12</b> · Eva’s view after ticking the checklist and completing the job with notes. The filters are now consumed, and her menu has no deadline monitor or audit log.</sub></td>
    <td><sub><b>13</b> · The administrator approves the completed work.</sub></td>
  </tr>
  <tr>
    <td><a href="agent-screenshots/14-incident-resolved.png"><img src="agent-screenshots/14-incident-resolved.png" alt="The resolved incident, whose timeline shows four entries labelled workorder created"></a></td>
    <td></td>
  </tr>
  <tr>
    <td><sub><b>14</b> · The incident resolved with a summary. Its timeline shows four “workorder created” entries, though only the first was a creation: the rest are later changes by Eva and the administrator.</sub></td>
    <td></td>
  </tr>
</table>

## Every screen

<table>
  <tr>
    <td width="50%"><a href="agent-screenshots/15-wo-board.png"><img src="agent-screenshots/15-wo-board.png" alt="The work order board"></a></td>
    <td width="50%"><a href="agent-screenshots/16-schedule.png"><img src="agent-screenshots/16-schedule.png" alt="The scheduling screen"></a></td>
  </tr>
  <tr>
    <td><sub><b>15</b> · Work order board</sub></td>
    <td><sub><b>16</b> · Scheduling</sub></td>
  </tr>
  <tr>
    <td><a href="agent-screenshots/17-assets.png"><img src="agent-screenshots/17-assets.png" alt="The asset tree"></a></td>
    <td><a href="agent-screenshots/18-inventory.png"><img src="agent-screenshots/18-inventory.png" alt="The inventory with low-stock alerts"></a></td>
  </tr>
  <tr>
    <td><sub><b>17</b> · Assets</sub></td>
    <td><sub><b>18</b> · Inventory</sub></td>
  </tr>
  <tr>
    <td><a href="agent-screenshots/19-movements.png"><img src="agent-screenshots/19-movements.png" alt="The stock movement ledger"></a></td>
    <td><a href="agent-screenshots/20-sla.png"><img src="agent-screenshots/20-sla.png" alt="The deadline monitor"></a></td>
  </tr>
  <tr>
    <td><sub><b>19</b> · Stock movements</sub></td>
    <td><sub><b>20</b> · Deadlines</sub></td>
  </tr>
  <tr>
    <td><a href="agent-screenshots/21-audit.png"><img src="agent-screenshots/21-audit.png" alt="The audit log"></a></td>
    <td><a href="agent-screenshots/22-admin.png"><img src="agent-screenshots/22-admin.png" alt="Organization and users"></a></td>
  </tr>
  <tr>
    <td><sub><b>21</b> · Audit log</sub></td>
    <td><sub><b>22</b> · Organization and users</sub></td>
  </tr>
  <tr>
    <td><a href="agent-screenshots/23-asset-detail.png"><img src="agent-screenshots/23-asset-detail.png" alt="Generator 15 selected in the asset tree, with its dependency graph"></a></td>
    <td></td>
  </tr>
  <tr>
    <td><sub><b>23</b> · Asset detail, with Generator 15’s dependency graph</sub></td>
    <td></td>
  </tr>
</table>
