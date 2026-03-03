const fs = require('fs');
const query = `
query {
  metaobjectsCount(type: "flow_email_notification__") {
    count
  }
}
`;
console.log(query);
