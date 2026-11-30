import type { RuntimeCommercialLicenseView } from '../../../../../../../hooks/use-runtime-commercial-license'

type RuntimeCommercialLicenseStatusProps = Pick<
  RuntimeCommercialLicenseView,
  'status' | 'hardwareId' | 'buyUrl' | 'awaitingPurchase'
> & { onBuy: () => void; idLabel?: RuntimeCommercialLicenseView['idLabel'] }

/** This fork hides Runtime commercial-license status and purchase UI. */
export function RuntimeCommercialLicenseStatus(_props: RuntimeCommercialLicenseStatusProps) {
  return null
}
