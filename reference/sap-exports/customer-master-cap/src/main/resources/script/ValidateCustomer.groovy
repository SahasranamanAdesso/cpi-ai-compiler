import com.sap.gateway.ip.core.customdev.util.Message
import groovy.json.JsonSlurper

def Message processData(Message message) {

    def body = message.getBody(String)
    def customer = new JsonSlurper().parseText(body)

    def requiredFields = ["name", "phone", "city", "country"]

    def missingFields = requiredFields.findAll { field ->
        customer[field] == null ||
        customer[field].toString().trim().isEmpty()
    }

    if (!missingFields.isEmpty()) {
        throw new Exception(
            "Missing required customer fields: " + missingFields.join(", ")
        )
    }

    return message
}