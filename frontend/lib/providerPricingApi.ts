/**
 * F19: the prices a clinician is responsible for, read and written through
 * /providers/me so there is no provider id in the URL to point elsewhere.
 *
 * A separate file rather than an addition to availabilityApi.ts, which another
 * branch is rewriting wholesale.
 */
import api from './api'

export interface MyServicePrice {
  id: string
  serviceId: string
  /** This clinician's own standard rate. Null means the clinic's price. */
  priceOverride: string | null
  /** This clinician's own follow-up rate. Null means the clinic's. */
  followUpPriceOverride: string | null
  service: {
    id: string
    name: string
    duration: number
    defaultPrice: string
    /** Null means a follow-up costs the same as a first visit here. */
    followUpPrice: string | null
    discipline?: { id: string; name: string } | null
  }
}

export interface MyServicePriceUpdate {
  priceOverride?: number | null
  followUpPriceOverride?: number | null
}

export const getMyServicePrices = async (): Promise<MyServicePrice[]> => {
  const { data } = await api.get<{
    success: boolean
    data: { providerServices: MyServicePrice[] }
  }>('/providers/me/services')
  return data.data.providerServices
}

/**
 * Sends only the price being edited. A key left out is left alone, so this
 * screen and the owner's provider page cannot wipe each other's price.
 */
export const updateMyServicePrice = async (
  serviceId: string,
  update: MyServicePriceUpdate
): Promise<MyServicePrice> => {
  const { data } = await api.put<{
    success: boolean
    data: { providerService: MyServicePrice }
  }>(`/providers/me/services/${serviceId}`, update)
  return data.data.providerService
}
