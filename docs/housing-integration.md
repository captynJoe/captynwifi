# CAPTYN Housing Integration

CAPTYN Wi-Fi is a sibling service to CAPTYN Housing.

Housing remains responsible for:

- resident and landlord UX
- buildings and room context
- package editing
- collecting or initiating payment
- showing payment/provisioning state to residents

CAPTYN Wi-Fi owns:

- payment intent replay/idempotency
- entitlements
- RADIUS projection rows
- RADIUS accounting ingestion
- MikroTik/RouterOS control-plane actions
- session disconnect/CoA workflows

## Integration surface

Housing calls these with `x-captyn-wifi-token: <CAPTYN_WIFI_INTEGRATION_TOKEN>`.
Everything that reads or changes entitlements is scoped to the building's site
(`/housing/sites/:siteId/...`), so the token can't touch another site's
customers.

- `POST /api/integrations/housing/link-codes`: "Get free WiFi" one-time code
- `GET /api/integrations/housing/sites/:siteId/plans`
- `GET /api/integrations/housing/sites/:siteId/entitlements`
- `GET /api/integrations/housing/sites/:siteId/sessions`
- `GET /api/integrations/housing/sites/:siteId/entitlements/:id/usage`
- `POST /api/integrations/housing/sites/:siteId/vouchers/bulk`
- `POST /api/integrations/housing/sites/:siteId/entitlements/:id/revoke`

Housing doesn't sell WiFi or forward payments: residents buy on the WiFi
portal. The old `payments/confirmed` and `packages/sync` endpoints were removed
because nothing called them and they could create access for any phone.

## Why Separate

Housing should not become the customer database for RouterOS. RouterOS should
ask FreeRADIUS. FreeRADIUS should read its own projection tables. CAPTYN Wi-Fi
bridges Housing payments into network authorization without coupling rent and
room operations to the access network.
