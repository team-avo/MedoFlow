/**
 * F19: the clinician's own prices go through /providers/me, so there is no
 * provider id in the URL for anything to point elsewhere, and a save carries
 * only the price being edited.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AxiosAdapter, InternalAxiosRequestConfig } from 'axios'
import api, { clearAccessToken, setAccessToken } from '@/lib/api'
import { getMyServicePrices, updateMyServicePrice } from '@/lib/providerPricingApi'

const calls: InternalAxiosRequestConfig[] = []
let reply: unknown = {}

const adapter: AxiosAdapter = async (config) => {
  calls.push(config)
  return {
    status: 200,
    statusText: '200',
    headers: {},
    config,
    data: { success: true, data: reply },
  }
}

const bodyOf = (config: InternalAxiosRequestConfig) =>
  JSON.parse(String(config.data)) as Record<string, unknown>

beforeEach(() => {
  calls.length = 0
  api.defaults.adapter = adapter
  setAccessToken('provider-token')
})

afterEach(() => {
  delete api.defaults.adapter
  clearAccessToken()
})

describe('getMyServicePrices', () => {
  it('reads the caller own services, with no id in the path', async () => {
    reply = { providerServices: [{ id: 'ps1', serviceId: 's1' }] }
    const rows = await getMyServicePrices()
    expect(rows).toHaveLength(1)
    expect(calls[0]!.method).toBe('get')
    expect(calls[0]!.url).toBe('/providers/me/services')
  })
})

describe('updateMyServicePrice', () => {
  beforeEach(() => {
    reply = { providerService: { id: 'ps1', serviceId: 's1' } }
  })

  it('sends only the price being edited', async () => {
    await updateMyServicePrice('s1', { followUpPriceOverride: 45 })
    expect(calls[0]!.method).toBe('put')
    expect(calls[0]!.url).toBe('/providers/me/services/s1')
    const body = bodyOf(calls[0]!)
    expect(body).toEqual({ followUpPriceOverride: 45 })
    // The price it does not name must not be in the body at all: the server
    // leaves an absent key alone, and would clear an explicit null.
    expect('priceOverride' in body).toBe(false)
  })

  it('sends null to clear a price, which is not the same as zero', async () => {
    await updateMyServicePrice('s1', { followUpPriceOverride: null })
    expect(bodyOf(calls[0]!)).toEqual({ followUpPriceOverride: null })

    await updateMyServicePrice('s1', { followUpPriceOverride: 0 })
    expect(bodyOf(calls[1]!)).toEqual({ followUpPriceOverride: 0 })
  })
})
