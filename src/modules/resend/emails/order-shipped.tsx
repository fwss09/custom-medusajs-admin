import { CustomerDTO, OrderDTO } from "@medusajs/framework/types"
import {
  Body, Container, Head, Heading,
  Html, Preview, Section, Text, Tailwind,
} from "@react-email/components"

type OrderShippedEmailProps = {
  order: OrderDTO & { customer: CustomerDTO }
}

function OrderShippedEmailComponent({ order }: OrderShippedEmailProps) {
  return (
    <Tailwind>
      <Html className="font-sans bg-gray-100">
        <Head />
        <Preview>Замовлення відправлене!</Preview>
        <Body className="bg-white my-10 mx-auto w-full max-w-2xl">
          <Container className="p-6">
            <Heading className="text-2xl font-bold text-center text-gray-800">
              Ваше замовлення #{order.id.slice(-10)} було відправлене!
            </Heading>
          </Container>
        </Body>
      </Html>
    </Tailwind>
  )
}

export const orderShippedEmail = (props: unknown) => (
  <OrderShippedEmailComponent {...(props as OrderShippedEmailProps)} />
)