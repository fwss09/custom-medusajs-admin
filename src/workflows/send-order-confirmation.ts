import {
  createWorkflow,
  when,
  WorkflowResponse,
} from "@medusajs/framework/workflows-sdk"
import { useQueryGraphStep, sendNotificationsStep } from "@medusajs/medusa/core-flows"

type WorkflowInput = {
  id: string
}

export const sendOrderConfirmationWorkflow = createWorkflow(
  "send-order-confirmation",
  ({ id }: WorkflowInput) => {
    const { data: orders } = useQueryGraphStep({
      entity: "order",
      fields: [
        "id",
        "display_id",
        "email",
        "currency_code",
        "total",
        "subtotal",
        "items.*",
        "shipping_address.*",
        "customer.*",
      ],
      filters: {
        id,
      },
      options: {
        throwIfKeyNotFound: true,
      },
    })

    const notification = when({ orders }, (data) => !!data.orders[0].email)
      .then(() => {
        return sendNotificationsStep([{
          to: orders[0].email!,
          channel: "email",
          template: "order-placed",
          data: {
            order: orders[0],
          },
        }])
      })

    return new WorkflowResponse({ notification })
  }
)