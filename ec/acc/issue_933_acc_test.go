// Licensed to Elasticsearch B.V. under one or more contributor
// license agreements. See the NOTICE file distributed with
// this work for additional information regarding copyright
// ownership. Elasticsearch B.V. licenses this file to you under
// the Apache License, Version 2.0 (the "License"); you may
// not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//     http://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing,
// software distributed under the License is distributed on an
// "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
// KIND, either express or implied.  See the License for the
// specific language governing permissions and limitations
// under the License.

package acc

import (
	"fmt"
	"testing"

	"github.com/hashicorp/terraform-plugin-testing/helper/acctest"
	"github.com/hashicorp/terraform-plugin-testing/helper/resource"
)

// TestAccReproduceIssue933 reproduces https://github.com/elastic/terraform-provider-ec/issues/933:
// an explicit but fully empty `kibana.config = {}` makes apply fail with
// "Provider produced inconsistent result after apply" because the planned non-null config
// object collapses to a null one once the API is read back after apply.
func TestAccReproduceIssue933(t *testing.T) {
	resName := "ec_deployment.issue_933"
	randomName := prefix + acctest.RandStringFromCharSet(10, acctest.CharSetAlphaNum)
	region := getRegion()
	template := setDefaultTemplate(region, defaultTemplate)

	cfg := fmt.Sprintf(`
data "ec_stack" "issue_933" {
  version_regex = "latest"
  region        = "%s"
}

resource "ec_deployment" "issue_933" {
  name                   = "%s"
  region                 = "%s"
  version                = data.ec_stack.issue_933.version
  deployment_template_id = "%s"

  elasticsearch = {
    hot = {
      size        = "1g"
      zone_count  = 1
      autoscaling = {}
    }
  }

  kibana = {
    size       = "1g"
    zone_count = 1
    config     = {}
  }
}
`, region, randomName, region, template)

	resource.ParallelTest(t, resource.TestCase{
		PreCheck:                 func() { testAccPreCheck(t) },
		ProtoV6ProviderFactories: testAccProviderFactory,
		CheckDestroy:             testAccDeploymentDestroy,
		Steps: []resource.TestStep{
			{
				Config: cfg,
				Check: resource.ComposeAggregateTestCheckFunc(
					resource.TestCheckResourceAttr(resName, "kibana.config.%", "5"),
				),
			},
		},
	})
}
