import { CustomerDTO, OrderDTO } from "@medusajs/framework/types"
import {
  Body,
  Container,
  Head,
  Heading,
  Html,
  Preview,
  Section,
  Text,
  Tailwind,
} from "@react-email/components"

type OrderShippedEmailProps = {
  order: OrderDTO & {
    customer?: CustomerDTO
    shipping_address?: OrderDTO["shipping_address"]
  }
}

function OrderShippedEmailComponent({ order }: OrderShippedEmailProps) {
  const recipientName =
    order.customer?.first_name || order.shipping_address?.first_name
  const orderNumber = order.display_id ?? order.id.slice(-10)

  return (
    <Tailwind>
      <Html className="font-sans bg-gray-100">
        <Head />
        <Preview>Ваше замовлення №{String(orderNumber)} вже відправлено</Preview>
        <Body className="bg-white my-10 mx-auto w-full max-w-2xl">
          <Container className="p-6">
            <Heading className="text-2xl font-bold text-center text-gray-800">
              {recipientName ? `${recipientName}, ваше замовлення відправлено!` : "Ваше замовлення відправлено!"}
            </Heading>
            <Section className="mt-4">
              <Text className="text-center text-gray-600">
                Замовлення №{orderNumber} передано перевізнику. Дякуємо за покупку!
              </Text>
            </Section>
            {order.shipping_address && (
              <Section className="mt-4 border-t border-gray-200 pt-4">
                <Text className="text-sm font-semibold text-gray-800">
                  Адреса доставки
                </Text>
                <Text className="text-sm text-gray-600">
                  {[order.shipping_address.city, order.shipping_address.address_1]
                    .filter(Boolean)
                    .join(", ")}
                </Text>
              </Section>
            )}
          </Container>
        </Body>
      </Html>
    </Tailwind>
  )
}

export const orderShippedEmail = (props: unknown) => (
  <OrderShippedEmailComponent {...(props as OrderShippedEmailProps)} />
)