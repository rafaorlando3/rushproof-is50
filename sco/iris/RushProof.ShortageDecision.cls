/// Sam's short-stock decision as a native SCO issue analysis.
/// The issue carries the verified facts in issueData (JSON, written by scripts.native_shortage_issue).
/// This class turns them into two SCO action scenarios and saves the analysis to the issue.
/// Nothing is shipped, reserved or promised: Sam's choice closes the issue with the chosen option.
Class RushProof.ShortageDecision Extends %RegisteredObject
{

Parameter FORMAT = "rushproof_shortage_issue_v1";

/// Called by RushProof.BP.ShortageAnalysis. Fails loudly when the facts are missing or inconsistent.
ClassMethod Fill(context As SC.Core.BP.IssueContext, request As SC.Core.BP.Message.IssueAnalysisRequest) As %Status
{
	// Bind the context to the issue and to the analysis record that SCO created for this run.
	set context.issueId = request.issueId
	set analysis = ##class(SC.Core.Data.Internal.IssueAnalysis).%OpenId(request.issueAnalysisId)
	if '$isobject(analysis) quit $$$ERROR($$$GeneralError, "RushProof shortage analysis: analysis "_request.issueAnalysisId_" not found")
	set context.analysis = analysis
	set issue = context.issue
	if '$isobject(issue) quit $$$ERROR($$$GeneralError, "RushProof shortage analysis: issue not found")
	try {
		set facts = ##class(%DynamicObject).%FromJSON(issue.issueData)
	} catch err {
		return $$$ERROR($$$GeneralError, "RushProof shortage analysis: issueData is not JSON")
	}
	if facts.format '= ..#FORMAT quit $$$ERROR($$$GeneralError, "RushProof shortage analysis: unexpected format "_facts.format)
	set plan = facts.plan, fefo = facts.fefo
	if '$isobject(plan) || '$isobject(fefo) quit $$$ERROR($$$GeneralError, "RushProof shortage analysis: both options are required")
	if (plan.orders - fefo.orders) '= (plan.added - fefo.removed) quit $$$ERROR($$$GeneralError, "RushProof shortage analysis: order arithmetic does not reconcile")

	set analysis = context.analysis
	// saveAnalysisToIssue copies severity and urgency from the analysis to the issue: keep the issue's values.
	set analysis.severity = issue.severity, analysis.urgency = issue.urgency
	set analysis.rootCauseAnalysis = "This week's stock cannot complete all "_facts."open_orders"_" open orders. The two plans differ in which orders ship first."
	set analysis.impactAnalysis = plan.orders_" of "_facts."open_orders"_" orders ship complete with the RushProof plan, "_fefo.orders_" with FEFO."
	set analysis.recommendation = "Pack "_plan.orders_" if the "_fefo.removed_" earlier dates can move. Else keep FEFO."

	set sc = ..AddScenario(context, 1, plan, 1)
	if $$$ISERR(sc) quit sc
	set sc = ..AddScenario(context, 2, fefo, 0)
	if $$$ISERR(sc) quit sc
	quit context.saveAnalysisToIssue()
}

ClassMethod AddScenario(context As SC.Core.BP.IssueContext, number As %Integer, option As %DynamicObject, recommended As %Integer) As %Status
{
	set sc = context.createNewScenario()
	if $$$ISERR(sc) quit sc
	set s = context.newScenario
	set s.optionNumber = number
	set s.optionName = option.name
	set s.description = option.description
	// Revenue of complete orders that ship this week, in USD. Days until the first promise that would wait.
	set s.costImpact = option.revenue
	set s.timeImpact = option.days
	set s.feasibility = 1
	set s.recommended = recommended
	set s.supportingData = option.%ToJSON()
	quit context.addScenarioToAnalysis()
}

}
