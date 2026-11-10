#include "fixture/weighted_sum.hpp"

#include <array>
#include <iostream>

int main() {
    const std::array values { 2, 5, 10 };
    const std::array negative { -3, 4, -2 };
    const std::array<int, 0> empty {};
    const std::array zero { 0, 0, 0 };
    const std::array single { 7 };
    if (github_ci_fixture::weighted_sum(values) != 42
        || github_ci_fixture::weighted_sum(negative) != -1
        || github_ci_fixture::weighted_sum(empty) != 0
        || github_ci_fixture::weighted_sum(zero) != 0
        || github_ci_fixture::weighted_sum(single) != 7) {
        std::cerr << "weighted_sum functional assertion failed\n";
        return 1;
    }
    std::cout << "5 weighted_sum functional assertions passed\n";
    return 0;
}
