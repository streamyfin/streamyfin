import Foundation

@main
enum TabBarPlacementRuleTests {
    static func expect(_ condition: Bool, _ message: @autoclosure () -> String) {
        precondition(condition, message())
    }

    static func width(_ view: Double, _ window: Double, _ reserve: Double) -> Double {
        TabBarPlacementRule.barWidth(view: view, window: window, reserve: reserve)
    }

    static func theBarLeavesThePanelItsRoom() {
        expect(width(1210, 1210, 410) == 800, "got \(width(1210, 1210, 410))")
    }

    static func aNarrowedPageKeepsItsWholeBar() {
        expect(width(800, 1210, 410) == 800, "got \(width(800, 1210, 410))")
    }

    static func uprightTheBarIsWhole() {
        expect(width(834, 834, 0) == 834, "got \(width(834, 834, 0))")
    }

    static func aWindowNarrowerThanTheReserveHasNoBar() {
        expect(width(300, 300, 410) == 0, "got \(width(300, 300, 410))")
    }

    static func theFreeRoomIsAtTheEndOfTheLine() {
        let left = TabBarPlacementRule.barX(view: 1210, width: 800, rightToLeft: false)
        let right = TabBarPlacementRule.barX(view: 1210, width: 800, rightToLeft: true)
        expect(left == 0, "the bar starts at the left, got \(left)")
        expect(right == 410, "in Arabic it ends at the right, got \(right)")
    }

    static func aLabelShortOfItsTextIsCut() {
        expect(TabBarPlacementRule.isCut(fits: 199, has: 190), "9 points of the text are missing")
    }

    static func aLabelWithItsRoomIsNot() {
        expect(!TabBarPlacementRule.isCut(fits: 199, has: 199.4), "the text has its room")
        expect(!TabBarPlacementRule.isCut(fits: 199.3, has: 199), "a rounding is no cut")
    }

    static func main() {
        theBarLeavesThePanelItsRoom()
        aNarrowedPageKeepsItsWholeBar()
        uprightTheBarIsWhole()
        aWindowNarrowerThanTheReserveHasNoBar()
        theFreeRoomIsAtTheEndOfTheLine()
        aLabelShortOfItsTextIsCut()
        aLabelWithItsRoomIsNot()
        print("TabBarPlacementRule tests passed")
    }
}
