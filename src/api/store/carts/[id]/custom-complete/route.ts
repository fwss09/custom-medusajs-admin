import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { completeCartWorkflow } from "@medusajs/medusa/core-flows"

export const POST = async (req: MedusaRequest, res: MedusaResponse) => {
  const { id } = req.params
  try {
    const { result } = await completeCartWorkflow(req.scope).run({
      input: { id: id },
      throwOnError: false 
    })
    return res.json({
      type: "order",
      order: result,
    })
  } catch (error: any) {
    console.error("ERROR:", error)
    return res.status(500).json({ type: "error", message: error.message })
  }
}
