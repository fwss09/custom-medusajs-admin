import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework"
import { Modules } from "@medusajs/framework/utils"

export default async function orderShippedHandler({
  event: { data },
  container,
}: SubscriberArgs<{ id: string; no_notification: boolean }>) {
  if (data.no_notification) {
    console.info(`[order-shipped] Notification disabled for shipment ${data.id}`)
    return
  }

  const query = container.resolve("query")

  const { data: [fulfillment] } = await query.graph({
    entity: "fulfillment",
    fields: [
      "id",
      "order.id",
      "order.email",
      "order.display_id",
      "order.items.*",
      "order.shipping_address.*",
      "order.customer.*",
    ],
    filters: { id: data.id },
  })

  if (!fulfillment) {
    throw new Error(`Shipment ${data.id} was not found while sending notification`)
  }

  if (!fulfillment.order?.email) {
    console.warn(
      `[order-shipped] No customer email for shipment ${data.id}; notification skipped`
    )
    return
  }

  const notificationModuleService = container.resolve(Modules.NOTIFICATION)

  try {
    await notificationModuleService.createNotifications({
      to: fulfillment.order.email,
      channel: "email",
      template: "order-shipped",
      data: {
        order: fulfillment.order,
      },
    })
    console.info(
      `[order-shipped] Shipment ${data.id} notification queued for order ${fulfillment.order.display_id}`
    )
  } catch (error) {
    console.error(
      `[order-shipped] Failed to notify ${fulfillment.order.email} for shipment ${data.id}`,
      error
    )
    throw error
  }
}

export const config: SubscriberConfig = {
  event: "shipment.created",
}