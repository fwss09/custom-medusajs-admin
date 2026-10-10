import {
    AbstractNotificationProviderService,
    MedusaError,
  } from "@medusajs/framework/utils"
  import { Logger } from "@medusajs/framework/types"
  import {
    ProviderSendNotificationDTO,
    ProviderSendNotificationResultsDTO,
  } from "@medusajs/framework/types"
  import { Resend } from "resend"
  import { CreateEmailOptions } from "resend"
  import { orderPlacedEmail } from "./emails/order-placed"
  import { orderShippedEmail } from "./emails/order-shipped"
  
  type ResendOptions = {
    api_key: string
    from: string
  }
  
  type InjectedDependencies = {
    logger: Logger
  }
  
  enum Templates {
    ORDER_PLACED = "order-placed",
    ORDER_SHIPPED = "order-shipped",
  }
  
  const templates: { [key in Templates]?: (props: unknown) => React.ReactNode } = {
    [Templates.ORDER_PLACED]: orderPlacedEmail,
    [Templates.ORDER_SHIPPED]: orderShippedEmail,
  }
  
  class ResendNotificationProviderService extends AbstractNotificationProviderService {
    static identifier = "notification-resend"
    private resendClient: Resend
    private options: ResendOptions
    private logger: Logger
  
    constructor(
      { logger }: InjectedDependencies,
      options: ResendOptions
    ) {
      super()
      this.resendClient = new Resend(options.api_key)
      this.options = options
      this.logger = logger
    }
  
    static validateOptions(options: Record<any, any>) {
      if (!options.api_key) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Option `api_key` is required in the provider's options."
        )
      }
      if (!options.from) {
        throw new MedusaError(
          MedusaError.Types.INVALID_DATA,
          "Option `from` is required in the provider's options."
        )
      }
    }
  
    getTemplate(template: Templates) {
      const allowedTemplates = Object.keys(templates)
      if (!allowedTemplates.includes(template)) {
        return null
      }
      return templates[template]
    }
  
    getTemplateSubject(template: Templates) {
      switch (template) {
        case Templates.ORDER_PLACED:
          return "Order Confirmation"
        case Templates.ORDER_SHIPPED:
          return "Ваше замовлення відправлено"
        default:
          return "New Email"
      }
    }
  
    async send(
      notification: ProviderSendNotificationDTO
    ): Promise<ProviderSendNotificationResultsDTO> {
      const template = this.getTemplate(notification.template as Templates)
  
      if (!template) {
        this.logger.error(
          `Couldn't find an email template for ${notification.template}.`
        )
        return {}
      }
  
      const emailOptions: CreateEmailOptions = {
        from: this.options.from,
        to: [notification.to],
        subject: this.getTemplateSubject(notification.template as Templates),
        react: template(notification.data),
      }
  
      const { data, error } = await this.resendClient.emails.send(emailOptions)
  
      if (error || !data) {
        this.logger.error("Failed to send email", error)
        throw new Error(
          `Resend failed to send ${notification.template}: ${
            error?.message || "no message details returned"
          }`
        )
      }
  
      return { id: data.id }
    }
  }
  
  export default ResendNotificationProviderService